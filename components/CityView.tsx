"use client";

// Street-level 3D view of one city. Everything is generated from the city's name
// (as a random seed), its population, biome, and the nearest water, so the same
// city always looks the same and grows as its population grows.

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export type CityInfo = {
  name: string;
  population: number;
  founder: string;
  description: string;
  biome?: string;
  temperature?: number;
  water?: { bearing: number; km: number } | null;
};

function rng(seedText: string) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const GROUND: Record<string, [number, number, number]> = {
  grassland: [0.2, 0.3, 0.11], forest: [0.09, 0.2, 0.07], rainforest: [0.06, 0.19, 0.05], steppe: [0.38, 0.36, 0.22],
  desert: [0.62, 0.5, 0.33], tundra: [0.4, 0.38, 0.32], "ice sheet": [0.85, 0.88, 0.92], "high mountains": [0.33, 0.3, 0.27],
  coast: [0.3, 0.33, 0.18], "volcanic crater (active lava)": [0.1, 0.09, 0.09],
};

const NOISE = /* glsl */ `
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm2(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a * n2(p); p *= 2.07; a *= 0.5; } return s; }
`;

const LIGHT = /* glsl */ `
uniform vec3 uSun; uniform float uDay; uniform vec3 uSky; uniform vec3 uFog; uniform vec3 uCamPos;
vec3 shade(vec3 albedo, vec3 N){
  float d = max(dot(N, uSun), 0.0) * uDay;
  vec3 sunCol = mix(vec3(1.0, 0.55, 0.3), vec3(1.0, 0.96, 0.9), smoothstep(0.0, 0.4, uSun.y));
  return albedo * (sunCol * d * 2.2 + uSky * (0.25 + 0.35 * N.y * 0.5 + 0.15));
}
vec3 fogit(vec3 c, vec3 wp){ float f = 1.0 - exp(-pow(length(wp - uCamPos) / 9000.0, 1.6)); return mix(c, uFog, f); }
`;

export default function CityView({ city, sunElevation, onClose }: { city: CityInfo; sunElevation: number; onClose: () => void }) {
  const mount = useRef<HTMLDivElement>(null);
  const [sunDeg, setSunDeg] = useState(Math.round(sunElevation));
  const setSun = useRef<(deg: number) => void>(() => {});
  useEffect(() => setSun.current(sunDeg), [sunDeg]);

  useEffect(() => {
    const el = mount.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    const mobile = Math.min(window.innerWidth, window.innerHeight) < 700;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, el.clientWidth / el.clientHeight, 1, 40000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = 1.48;
    controls.minDistance = 40;
    controls.maxDistance = 7000;
    controls.screenSpacePanning = false;

    const rand = rng(city.name.toLowerCase());
    const pop = Math.max(10, city.population);
    const lots = Math.round(Math.min(2600, Math.max(40, Math.sqrt(pop) * 0.65)));
    const PITCH = 70, STREET = 14;
    const R = Math.sqrt(lots / Math.PI) * PITCH;
    const logPop = Math.log10(pop);
    const maxH = logPop < 4 ? 10 : 10 + (logPop - 4) * 125;
    const biome = city.biome ?? "grassland";
    const ground = GROUND[biome] ?? GROUND.grassland;
    const snowy = (city.temperature ?? 0.5) < 0.18 || biome === "ice sheet";

    // Coastline: put the shore in the direction of the nearest water, if it's close.
    let waterDir: THREE.Vector2 | null = null, coast = 0;
    if (city.water && city.water.km <= 70) {
      const b = (city.water.bearing * Math.PI) / 180;
      waterDir = new THREE.Vector2(Math.sin(b), -Math.cos(b)); // x = east, z = south
      coast = Math.max(R + 120, Math.min(city.water.km * 1000 * 0.25, 3500));
    }
    const shoreDist = (x: number, z: number) => (waterDir ? x * waterDir.x + z * waterDir.y - coast : -1e9);
    const hillAmp = biome === "high mountains" ? 700 : biome.includes("volcan") ? 500 : snowy ? 150 : 60;
    const vn = (x: number, z: number) => {
      // cheap deterministic value noise for terrain heights
      const s = Math.sin(x * 0.0011 + 1.3) * Math.cos(z * 0.0009 - 0.7) + 0.5 * Math.sin(x * 0.0027 + z * 0.0021) + 0.25 * Math.sin(z * 0.006 - x * 0.004);
      return s;
    };
    const heightAt = (x: number, z: number) => {
      const r = Math.hypot(x, z);
      let h = 2 + hillAmp * Math.max(0, vn(x, z) + 0.6) * THREE.MathUtils.smoothstep(r, R + 200, R + 3500);
      const d = shoreDist(x, z);
      h -= THREE.MathUtils.smoothstep(d, -250, 350) * (h + 30);
      return h;
    };

    // Sky dome
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { uSun: { value: new THREE.Vector3() }, uDay: { value: 1 } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uSun; uniform float uDay; varying vec3 vDir;
        float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        void main(){
          vec3 d = normalize(vDir); float up = max(d.y, 0.0);
          vec3 dayZen = vec3(0.18, 0.38, 0.78), dayHor = vec3(0.62, 0.74, 0.9);
          vec3 duskHor = vec3(1.0, 0.5, 0.25), nightZen = vec3(0.005, 0.008, 0.02), nightHor = vec3(0.02, 0.03, 0.06);
          float dusk = exp(-pow(uSun.y * 5.0, 2.0));
          vec3 hor = mix(mix(nightHor, dayHor, uDay), duskHor, dusk * 0.8 * max(dot(normalize(d.xz + 1e-4), normalize(uSun.xz + 1e-4)) * 0.5 + 0.5, 0.0));
          vec3 zen = mix(nightZen, dayZen, uDay);
          vec3 c = mix(hor, zen, pow(up, 0.45));
          float s = max(dot(d, uSun), 0.0);
          c += vec3(1.0, 0.85, 0.6) * (pow(s, 900.0) * 30.0 + pow(s, 12.0) * 0.25) * smoothstep(-0.05, 0.02, uSun.y);
          vec3 q = floor(d * 400.0); float st = step(0.9975, h(q)) * (1.0 - uDay) * up;
          c += vec3(st);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(30000, 32, 16), skyMat));

    const common = () => ({
      uSun: { value: new THREE.Vector3(0, 1, 0) }, uDay: { value: 1 }, uSky: { value: new THREE.Color() },
      uFog: { value: new THREE.Color() }, uCamPos: { value: camera.position }, uTime: { value: 0 },
    });

    // Ground
    const groundGeo = new THREE.PlaneGeometry(18000, 18000, 300, 300);
    groundGeo.rotateX(-Math.PI / 2);
    const gp = groundGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) gp.setY(i, heightAt(gp.getX(i), gp.getZ(i)));
    groundGeo.computeVertexNormals();
    const groundMat = new THREE.ShaderMaterial({
      uniforms: { ...common(), uGround: { value: new THREE.Vector3(...ground) }, uR: { value: R }, uSnow: { value: snowy ? 1 : 0 }, uPitch: { value: PITCH }, uStreet: { value: STREET } },
      vertexShader: `varying vec3 vW; varying vec3 vN; void main(){ vW = (modelMatrix * vec4(position, 1.0)).xyz; vN = normal; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
      fragmentShader: `${NOISE}${LIGHT}
        uniform vec3 uGround; uniform float uR, uSnow, uPitch, uStreet; varying vec3 vW; varying vec3 vN;
        void main(){
          vec3 N = normalize(vN);
          float r = length(vW.xz);
          vec3 c = uGround * (0.75 + 0.5 * fbm2(vW.xz * 0.004)) * (0.85 + 0.3 * n2(vW.xz * 0.08));
          c = mix(c, vec3(0.3, 0.28, 0.26), smoothstep(0.75, 0.6, N.y));             // rocky slopes
          c = mix(c, vec3(0.9, 0.92, 0.95), uSnow * smoothstep(0.5, 0.8, N.y));
          c = mix(c, vec3(0.86, 0.9, 0.95), smoothstep(250.0, 600.0, vW.y));          // snowy peaks
          c = mix(vec3(0.66, 0.6, 0.45), c, smoothstep(0.5, 2.5, vW.y));               // beach
          vec2 g = mod(vW.xz + uPitch * 0.5, uPitch);
          float road = (step(g.x, uStreet) + step(g.y, uStreet)) * (1.0 - smoothstep(uR, uR + uPitch, r));
          float inCity = 1.0 - smoothstep(uR - uPitch, uR + uPitch * 2.0, r);
          c = mix(c, vec3(0.32, 0.31, 0.3), inCity * 0.6);                              // paved lots
          c = mix(c, vec3(0.07, 0.07, 0.075), clamp(road, 0.0, 1.0));
          vec3 col = shade(c, N);
          // streetlights at intersections after dark
          float lamp = step(g.x, uStreet) * step(g.y, uStreet) * (1.0 - smoothstep(uR, uR + uPitch, r));
          vec2 lg = g - uStreet * 0.5; float glow = exp(-dot(lg, lg) / 30.0) * 3.0 + clamp(road, 0.0, 1.0) * 0.12;
          col += vec3(1.0, 0.6, 0.25) * (lamp * glow + clamp(road, 0.0, 1.0) * 0.06) * (1.0 - uDay);
          gl_FragColor = vec4(fogit(col, vW), 1.0);
        }`,
    });
    scene.add(new THREE.Mesh(groundGeo, groundMat));

    // Water
    let waterMat: THREE.ShaderMaterial | null = null;
    if (waterDir) {
      waterMat = new THREE.ShaderMaterial({
        transparent: true,
        uniforms: common(),
        vertexShader: `varying vec3 vW; void main(){ vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
        fragmentShader: `${NOISE}${LIGHT} uniform float uTime; varying vec3 vW;
          void main(){
            vec2 p = vW.xz * 0.02;
            float e = 0.6;
            float hx = fbm2(p + vec2(e, 0) + uTime * 0.05) - fbm2(p - vec2(e, 0) + uTime * 0.05);
            float hz = fbm2(p + vec2(0, e) - uTime * 0.04) - fbm2(p - vec2(0, e) - uTime * 0.04);
            vec3 N = normalize(vec3(-hx * 0.35, 1.0, -hz * 0.35));
            vec3 V = normalize(uCamPos - vW);
            float fres = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
            vec3 deep = vec3(0.01, 0.06, 0.1) * (0.3 + 0.7 * uDay);
            vec3 col = mix(deep, uSky * 0.9, fres);
            vec3 H = normalize(uSun + V);
            col += vec3(1.0, 0.9, 0.75) * pow(max(dot(N, H), 0.0), 300.0) * 6.0 * uDay;
            gl_FragColor = vec4(fogit(col, vW), 0.96);
          }`,
      });
      const water = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), waterMat);
      water.position.y = 0.3;
      scene.add(water);
    }

    // Buildings
    const spots: { x: number; z: number; w: number; d: number; h: number; seed: number }[] = [];
    const rc = Math.ceil(R / PITCH) + 1;
    for (let i = -rc; i <= rc; i++) {
      for (let j = -rc; j <= rc; j++) {
        const cx = i * PITCH, cz = j * PITCH, r = Math.hypot(cx, cz);
        const edge = r / R;
        if (edge > 1 + rand() * 0.25) continue;
        if (shoreDist(cx, cz) > -90) continue;
        const down = Math.exp(-Math.pow(edge / 0.38, 2));
        // split the block into 1-4 lots
        const split = rand() < 0.5 ? 1 : 2;
        const lot = (PITCH - STREET) / split;
        for (let a = 0; a < split; a++)
          for (let b = 0; b < split; b++) {
            if (rand() < 0.08 + edge * 0.25) continue; // gaps: parks, plazas
            const x = cx - (PITCH - STREET) / 2 + lot * (a + 0.5);
            const z = cz - (PITCH - STREET) / 2 + lot * (b + 0.5);
            const w = lot * (0.55 + rand() * 0.35), d = lot * (0.55 + rand() * 0.35);
            const h = 4 + Math.pow(rand(), 2.2) * (maxH * down + (logPop < 4 ? 3 : 14)) + rand() * (logPop < 4 ? 3 : 6);
            spots.push({ x, z, w, d, h, seed: rand() });
          }
      }
    }
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const seeds = new Float32Array(spots.length);
    spots.forEach((s, i) => (seeds[i] = s.seed));
    box.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 1));
    const bMat = new THREE.ShaderMaterial({
      uniforms: common(),
      vertexShader: `attribute float aSeed; varying vec3 vW; varying vec3 vN; varying float vSeed; varying vec3 vScale;
        void main(){
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vW = w.xyz; vN = normalize(mat3(instanceMatrix) * normal); vSeed = aSeed;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `${NOISE}${LIGHT} varying vec3 vW; varying vec3 vN; varying float vSeed;
        void main(){
          vec3 N = normalize(vN);
          vec3 concrete = vec3(0.56, 0.54, 0.5), glass = vec3(0.22, 0.27, 0.33), brick = vec3(0.45, 0.29, 0.23), sand = vec3(0.7, 0.62, 0.48);
          vec3 base = vSeed < 0.35 ? concrete : vSeed < 0.6 ? glass : vSeed < 0.8 ? brick : sand;
          base *= 0.85 + 0.3 * fract(vSeed * 37.0);
          vec3 col;
          if (N.y > 0.5) {
            col = shade(base * 0.55, N);                                            // roof
          } else {
            vec2 t = vec2(-N.z, N.x);
            float u = dot(vW.xz, t) / 2.8, v = vW.y / 3.4;
            vec2 cell = floor(vec2(u, v)); vec2 f = fract(vec2(u, v));
            float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.28, f.y) * step(f.y, 0.78) * step(1.0, vW.y);
            vec3 wall = shade(base, N);
            vec3 pane = shade(vec3(0.08, 0.1, 0.13), N) + uSky * 0.12 * uDay;
            col = mix(wall, pane, win * 0.85);
            float lit = step(0.5, h21(cell + vSeed * 91.0)) * win;
            vec3 warm = mix(vec3(1.0, 0.75, 0.45), vec3(0.85, 0.9, 1.0), step(0.8, h21(cell * 1.7 + vSeed)));
            col += warm * lit * (1.0 - uDay) * 1.6;
          }
          gl_FragColor = vec4(fogit(col, vW), 1.0);
        }`,
    });
    const buildings = new THREE.InstancedMesh(box, bMat, Math.max(1, spots.length));
    const m = new THREE.Matrix4();
    spots.forEach((s, i) => {
      m.compose(new THREE.Vector3(s.x, heightAt(s.x, s.z) - 0.5, s.z), new THREE.Quaternion(), new THREE.Vector3(s.w, s.h, s.d));
      buildings.setMatrixAt(i, m);
    });
    buildings.count = spots.length;
    scene.add(buildings);

    const mats = [groundMat, bMat, ...(waterMat ? [waterMat] : [])];
    const applySun = (deg: number) => {
      const e = THREE.MathUtils.degToRad(deg), az = THREE.MathUtils.degToRad(140);
      const sun = new THREE.Vector3(Math.cos(e) * Math.sin(az), Math.sin(e), Math.cos(e) * Math.cos(az));
      const day = THREE.MathUtils.smoothstep(Math.sin(e), -0.12, 0.18);
      const sky = new THREE.Color(0.02, 0.03, 0.06).lerp(new THREE.Color(0.55, 0.68, 0.88), day);
      const dusk = Math.exp(-Math.pow(sun.y * 5, 2));
      const fog = sky.clone().lerp(new THREE.Color(0.9, 0.55, 0.35), dusk * 0.5 * day + dusk * 0.15);
      skyMat.uniforms.uSun.value.copy(sun);
      skyMat.uniforms.uDay.value = day;
      for (const mt of mats) {
        mt.uniforms.uSun.value.copy(sun);
        mt.uniforms.uDay.value = day;
        mt.uniforms.uSky.value.copy(sky);
        mt.uniforms.uFog.value.copy(fog);
      }
      renderer.toneMappingExposure = 0.9 + (1 - day) * 0.5;
    };
    setSun.current = applySun;
    applySun(sunElevation);

    const start = Math.max(260, R * 1.3) * (camera.aspect < 1 ? 1.7 : 1);
    camera.position.set(start * 0.8, start * 0.55 + maxH * 0.6, start);
    controls.target.set(0, Math.min(maxH * 0.2, 60), 0);

    const timer = new THREE.Timer();
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      timer.update();
      if (waterMat) waterMat.uniforms.uTime.value = timer.getElapsed();
      controls.update();
      renderer.render(scene, camera);
    };
    tick();
    const onResize = () => {
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city.name]);

  const label = sunDeg > 8 ? "Day" : sunDeg > -6 ? "Dusk" : "Night";
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000", zIndex: 10 }}>
      <div ref={mount} style={{ position: "absolute", inset: 0 }} />
      <button
        onClick={onClose}
        style={{ position: "absolute", top: 20, left: 20, background: "rgba(6,10,18,.7)", color: "#e8edf5", border: "1px solid rgba(255,255,255,.25)", borderRadius: 8, padding: "8px 14px", fontSize: 14, cursor: "pointer" }}
      >
        ← Planet
      </button>
      <div style={{ position: "absolute", top: 70, left: 20, right: 20, maxWidth: 420, color: "#e8edf5", textShadow: "0 1px 4px #000", pointerEvents: "none" }}>
        <div style={{ fontSize: 26, fontWeight: 300 }}>{city.name}</div>
        <div style={{ fontSize: 13, opacity: 0.8 }}>
          pop {city.population.toLocaleString()} · {city.biome ?? "unknown terrain"} · founded by {city.founder}
        </div>
        <div style={{ fontSize: 13, opacity: 0.75, marginTop: 6 }}>{city.description}</div>
      </div>
      <div style={{ position: "absolute", bottom: 24, left: "50%", transform: "translateX(-50%)", width: "min(360px, calc(100vw - 40px))",
        background: "rgba(6,10,18,.7)", border: "1px solid rgba(255,255,255,.15)", borderRadius: 10, padding: "10px 14px", color: "#e8edf5", fontSize: 13 }}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
          <span>Time of day</span><span>{label}</span>
        </div>
        <input type="range" min={-25} max={70} value={sunDeg} onChange={(e) => setSunDeg(Number(e.target.value))} style={{ width: "100%" }} />
      </div>
    </div>
  );
}
