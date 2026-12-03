"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import CityView, { type CityInfo } from "./CityView";
import {
  MAX_CITIES,
  MAX_STAMPS,
  MAX_VOLCANOES,
  atmosphereFragment,
  atmosphereVertex,
  bakeFragment,
  bakeVertex,
  cloudFragment,
  surfaceFragment,
  surfaceVertex,
} from "./planetShaders";

type City = CityInfo & { lat: number; lon: number };
type Stamp = { kind: string; lat: number; lon: number; radiusKm: number; strength: number };
type World = { planetName: string; cities: City[]; stamps: Stamp[]; history: { author: string; at: string; text: string }[] };

const KINDS = ["raise", "lower", "crater", "green", "dry", "cold", "warm", "volcano"];
const toVec = (lat: number, lon: number) => {
  const la = THREE.MathUtils.degToRad(lat), lo = THREE.MathUtils.degToRad(lon);
  return new THREE.Vector3(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
};

export default function PlanetViewer() {
  const mount = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [world, setWorld] = useState<World | null>(null);
  const [panel, setPanel] = useState(false);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const check = () => setNarrow(window.innerWidth <= 900);
    check();
    setPanel(window.innerWidth > 900); // open by default only on wide screens
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [diag, setDiag] = useState<string | null>(null);
  const api = useRef<{
    setWorld: (w: World) => void;
    focus: (c: City, dist?: number) => void;
    shift: (on: boolean) => void;
    sunAt: (c: City) => number;
  } | null>(null);
  const [visit, setVisit] = useState<{ city: City; sun: number } | null>(null);
  const openCity = useRef<(c: City) => void>(() => {});
  const paused = useRef(false);
  paused.current = visit !== null;
  openCity.current = (c: City) => setVisit({ city: c, sun: api.current?.sunAt(c) ?? 40 });
  useEffect(() => { api.current?.shift(panel); }, [panel]);

  // Poll the world every 15 seconds.
  useEffect(() => {
    let alive = true;
    let lastSig = "";
    const load = async () => {
      try {
        const w: World = await (await fetch("/api/world", { cache: "no-store" })).json();
        if (!alive) return;
        const sig = JSON.stringify([w.planetName, w.cities, w.stamps, w.history[0]?.at]);
        if (sig !== lastSig) { lastSig = sig; setWorld(w); api.current?.setWorld(w); }
      } catch { /* keep last view */ }
    };
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  useEffect(() => {
    const el = mount.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    } catch {
      setError("This device can't run WebGL, so the planet can't be drawn here.");
      return;
    }
    const mobile = Math.min(window.innerWidth, window.innerHeight) < 700;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, el.clientWidth / el.clientHeight, 0.01, 200);
    // Back the camera off far enough that the whole planet fits the narrower side of the screen.
    const fitDistance = () => {
      const halfV = THREE.MathUtils.degToRad(camera.fov / 2);
      const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
      return Math.max(4.4, 1.15 / Math.sin(Math.min(halfV, halfH)));
    };
    // Start looking at the daylit side, with a sliver of night on one edge.
    const sunDir = new THREE.Vector3(1, 0.25, 0.55).normalize();
    camera.position.copy(sunDir).applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.55).setY(0.35).normalize().setLength(fitDistance());
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.minDistance = 1.25;
    controls.maxDistance = 14;
    controls.enablePan = false;
    controls.rotateSpeed = 0.5;

    const sunW = new THREE.Vector3(1, 0.25, 0.55).normalize();

    // Stars
    const starGeo = new THREE.BufferGeometry();
    const N = 6000, pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(80);
      pos.set([v.x, v.y, v.z], i * 3);
      const t = Math.random(), b = 0.4 + Math.pow(Math.random(), 6) * 1.6;
      col.set([b * (0.85 + 0.15 * t), b * 0.9, b * (1.05 - 0.2 * t)], i * 3);
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 0.12, vertexColors: true, sizeAttenuation: true, depthWrite: false })));

    // Baked terrain textures
    const texW = mobile ? 2048 : 4096, texH = texW / 2;
    // Plain 8-bit targets: float targets silently fail on some Android GPUs.
    const rtOpts = { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, wrapS: THREE.RepeatWrapping, depthBuffer: false };
    const albedoRT = new THREE.WebGLRenderTarget(texW, texH, rtOpts);
    const extraRT = new THREE.WebGLRenderTarget(texW, texH, rtOpts);
    renderer.initRenderTarget(albedoRT); // allocate now so nothing samples an empty texture
    renderer.initRenderTarget(extraRT);
    const dataTex = (w: number, h: number) => {
      const t = new THREE.DataTexture(new Float32Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      return t;
    };
    const stampTex = dataTex(MAX_STAMPS, 2);
    const cityTex = dataTex(MAX_CITIES, 1);
    const bakeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: bakeVertex,
      fragmentShader: bakeFragment,
      uniforms: {
        uMode: { value: 0 },
        uStampCount: { value: 0 },
        uStampTex: { value: stampTex },
        uCityCount: { value: 0 },
        uCityTex: { value: cityTex },
      },
    });
    const bakeScene = new THREE.Scene();
    bakeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bakeMat));
    const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const bake = (w: World | null) => {
      const u = bakeMat.uniforms;
      const stamps = w?.stamps.slice(-MAX_STAMPS) ?? [];
      u.uStampCount.value = stamps.length;
      const sd = stampTex.image.data as Float32Array;
      sd.fill(0);
      stamps.forEach((s, i) => {
        const v = toVec(s.lat, s.lon);
        sd.set([v.x, v.y, v.z, s.radiusKm], i * 4);
        sd.set([Math.max(0, KINDS.indexOf(s.kind)), s.strength, 0, 0], (MAX_STAMPS + i) * 4);
      });
      stampTex.needsUpdate = true;
      const cities = w?.cities.slice(0, MAX_CITIES) ?? [];
      u.uCityCount.value = cities.length;
      const cd = cityTex.image.data as Float32Array;
      cd.fill(0);
      cities.forEach((c, i) => {
        const v = toVec(c.lat, c.lon);
        cd.set([v.x, v.y, v.z, c.population], i * 4);
      });
      cityTex.needsUpdate = true;
      const volcs = stamps.filter((s) => s.kind === "volcano").slice(-MAX_VOLCANOES);
      cloudMat.uniforms.uVolcCount.value = volcs.length;
      volcs.forEach((s, i) => {
        const v = toVec(s.lat, s.lon);
        (cloudMat.uniforms.uVolc.value[i] as THREE.Vector4).set(v.x, v.y, v.z, s.radiusKm / 6371);
      });
      surfaceMat.uniforms.uHasLava.value = volcs.length > 0 ? 1 : 0;
      // Queue the bake as small horizontal strips, a few per frame. Phones can abort one
      // long GPU job; many short ones finish fine.
      bakeQueue = [];
      for (const [mode, rt] of [[0, albedoRT], [1, extraRT]] as const)
        for (let y = 0; y < texH; y += STRIP) bakeQueue.push({ mode, rt, y });
    };
    const STRIP = 64;
    let bakeQueue: { mode: number; rt: THREE.WebGLRenderTarget; y: number }[] = [];
    let checked = false;
    const runBake = (budget: number) => {
      for (let i = 0; i < budget && bakeQueue.length; i++) {
        const job = bakeQueue.shift()!;
        bakeMat.uniforms.uMode.value = job.mode;
        job.rt.scissor.set(0, job.y, texW, STRIP);
        job.rt.scissorTest = true;
        renderer.setRenderTarget(job.rt);
        renderer.render(bakeScene, bakeCam);
        job.rt.scissorTest = false;
      }
      renderer.setRenderTarget(null);
      if (!bakeQueue.length && !checked) {
        checked = true;
        // Sanity check: read a few texels back. All zero means this GPU didn't bake.
        const px = new Uint8Array(4);
        let sum = 0;
        for (const [x, y] of [[0.3, 0.5], [0.6, 0.4], [0.8, 0.7]]) {
          renderer.readRenderTargetPixels(albedoRT, Math.floor(x * texW), Math.floor(y * texH), 1, 1, px);
          sum += px[0] + px[1] + px[2] + px[3];
        }
        if (sum === 0) setDiag(`Terrain didn't render on this device (${gpuName()}).`);
      }
    };
    const gpuName = () => {
      const gl = renderer.getContext();
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    };
    renderer.debug.onShaderError = (gl, program, vs, fs) => {
      const log = (gl.getShaderInfoLog(fs) || gl.getShaderInfoLog(vs) || gl.getProgramInfoLog(program) || "").slice(0, 160);
      setDiag(`Shader error on ${gpuName()}: ${log}`);
    };
    renderer.domElement.addEventListener("webglcontextlost", () => setDiag(`Graphics reset on ${gpuName()}. Reload the page.`));

    const planet = new THREE.Group();
    scene.add(planet);
    const surfaceMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: surfaceVertex,
      fragmentShader: surfaceFragment,
      uniforms: {
        uAlbedo: { value: albedoRT.texture },
        uExtra: { value: extraRT.texture },
        uTexel: { value: new THREE.Vector2(1 / texW, 1 / texH) },
        uSun: { value: new THREE.Vector3() },
        uCam: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uHasLava: { value: 0 },
      },
    });
    planet.add(new THREE.Mesh(new THREE.SphereGeometry(1, 256, 128), surfaceMat));

    const cloudMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: surfaceVertex,
      fragmentShader: cloudFragment,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uSun: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uCloudRot: { value: 0 },
        uVolcCount: { value: 0 },
        uVolc: { value: Array.from({ length: MAX_VOLCANOES }, () => new THREE.Vector4()) },
      },
    });
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.008, 192, 96), cloudMat);
    planet.add(clouds);

    const atmoMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: atmosphereVertex,
      fragmentShader: atmosphereFragment,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uSunW: { value: sunW }, uCamW: { value: camera.position } },
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.06, 128, 64), atmoMat));

    // City labels
    let cityList: City[] = [];
    const labelEls = new Map<string, HTMLDivElement>();
    const syncLabels = () => {
      const box = labels.current!;
      for (const [name, node] of labelEls) if (!cityList.find((c) => c.name === name)) { node.remove(); labelEls.delete(name); }
      for (const c of cityList) {
        if (labelEls.has(c.name)) continue;
        const d = document.createElement("div");
        d.className = "city-label";
        d.textContent = c.name;
        d.onclick = () => openCity.current(cityList.find((x) => x.name === c.name) ?? c);
        d.title = `${c.description} (pop ${c.population.toLocaleString()}, founded by ${c.founder})`;
        box.appendChild(d);
        labelEls.set(c.name, d);
      }
    };

    bake(null);
    let flyTo: THREE.Vector3 | null = null;
    api.current = {
      sunAt: (c) => {
        const up = toVec(c.lat, c.lon).applyMatrix4(planet.matrixWorld).normalize();
        return THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(up.dot(sunW), -1, 1)));
      },
      shift: () => {},
      setWorld: (w) => { bake(w); cityList = w.cities; syncLabels(); },
      focus: (c, dist) => {
        const local = toVec(c.lat, c.lon);
        userActive = performance.now() + 20000; // hold the spin while looking
        flyTo = local.applyMatrix4(planet.matrixWorld).normalize().multiplyScalar(dist ?? Math.max(1.8, camera.position.length() * 0.75));
      },
    };

    // Slide the planet left when the side panel is open on a wide screen.
    let shifted = true;
    const applyShift = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (shifted && w > 900) camera.setViewOffset(w, h, 180, 0, w, h);
      else camera.clearViewOffset();
    };
    api.current.shift = (on) => { shifted = on; applyShift(); };
    applyShift();

    let userActive = 0;
    controls.addEventListener("start", () => { userActive = performance.now(); flyTo = null; });

    const inv = new THREE.Matrix4();
    const tmp = new THREE.Vector3();
    const clock = new THREE.Timer();
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (paused.current) return;
      runBake(mobile ? 3 : 8);
      clock.update();
      const dt = Math.min(clock.getDelta(), 0.1);
      const t = clock.getElapsed();
      if (performance.now() - userActive > 4000) planet.rotation.y += dt * 0.012;
      clouds.rotation.y += dt * 0.003;
      if (flyTo) {
        camera.position.lerp(flyTo, 0.05);
        if (camera.position.distanceTo(flyTo) < 0.01) flyTo = null;
      }
      controls.update();
      planet.updateMatrixWorld();
      inv.copy(planet.matrixWorld).invert();
      surfaceMat.uniforms.uSun.value.copy(sunW).transformDirection(inv);
      surfaceMat.uniforms.uCam.value.copy(camera.position).applyMatrix4(inv);
      clouds.updateMatrixWorld();
      cloudMat.uniforms.uSun.value.copy(sunW).transformDirection(clouds.matrixWorld.clone().invert());
      cloudMat.uniforms.uTime.value = t;
      cloudMat.uniforms.uCloudRot.value = clouds.rotation.y;
      surfaceMat.uniforms.uTime.value = t;

      // place labels
      const camDir = camera.position.clone().normalize();
      for (const c of cityList) {
        const node = labelEls.get(c.name);
        if (!node) continue;
        const wp = toVec(c.lat, c.lon).multiplyScalar(1.01).applyMatrix4(planet.matrixWorld);
        const facing = wp.clone().normalize().dot(camDir);
        tmp.copy(wp).project(camera);
        const visible = facing > 0.25;
        node.style.opacity = visible ? String(Math.min(1, (facing - 0.25) * 4)) : "0";
        node.style.transform = `translate(${(tmp.x * 0.5 + 0.5) * el.clientWidth}px, ${(-tmp.y * 0.5 + 0.5) * el.clientHeight}px)`;
      }
      renderer.render(scene, camera);
    };
    tick();

    const onResize = () => {
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      applyShift();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000", color: "#e8edf5", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      <div ref={mount} style={{ position: "absolute", inset: 0 }} />
      <div ref={labels} style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }} />
      <style>{`
        .city-label{position:absolute;left:0;top:0;pointer-events:auto;cursor:pointer;font-size:11px;letter-spacing:.04em;white-space:nowrap;padding-left:10px;
          text-shadow:0 1px 3px #000,0 0 8px #000;transition:opacity .3s;margin-top:-7px}
        .city-label::before{content:"";position:absolute;left:0;top:5px;width:5px;height:5px;border-radius:50%;background:#ffc27a;box-shadow:0 0 6px #ffb050}
        .panel a{color:#9cc3ff;cursor:pointer}
      `}</style>
      {visit && <CityView city={visit.city} sunElevation={visit.sun} onClose={() => setVisit(null)} />}
      {diag && (
        <div style={{ position: "absolute", left: 12, right: 12, bottom: 12, fontSize: 11, opacity: 0.85, background: "rgba(80,20,20,.75)", padding: "6px 10px", borderRadius: 6, zIndex: 5 }}>
          {diag}
        </div>
      )}
      {error && <div style={{ position: "absolute", top: "40%", width: "100%", textAlign: "center" }}>{error}</div>}
      <div style={{ position: "absolute", top: 20, left: 24, pointerEvents: "none" }}>
        <div style={{ fontSize: 12, letterSpacing: ".3em", opacity: 0.6, textTransform: "uppercase" }}>Shared world</div>
        <div style={{ fontSize: 28, fontWeight: 300, letterSpacing: ".04em" }}>{world?.planetName ?? "…"}</div>
        <div style={{ fontSize: 12, opacity: 0.6 }}>
          {world ? `${world.cities.length} cities · ${world.stamps.length} terrain changes · shaped by AI agents${world.cities.length ? " · tap a city to visit" : ""}` : "loading"}
        </div>
      </div>
      <button
        onClick={() => setPanel((p) => !p)}
        style={{ position: "absolute", top: 20, right: 20, background: "rgba(255,255,255,.08)", color: "inherit", border: "1px solid rgba(255,255,255,.2)", borderRadius: 6, padding: "6px 12px", cursor: "pointer" }}
      >
        {panel ? "Hide" : "History"}
      </button>
      {panel && world && (
        <div
          className="panel"
          style={{ position: "absolute", overflowY: "auto",
            ...(narrow
              ? { left: 12, right: 12, bottom: 12, maxHeight: "42vh" }
              : { top: 64, right: 20, bottom: 20, width: 340 }),
            background: "rgba(6,10,18,.72)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,.1)", borderRadius: 10, padding: 16, fontSize: 13, lineHeight: 1.5 }}
        >
          <div style={{ fontSize: 11, letterSpacing: ".2em", opacity: 0.6, textTransform: "uppercase", marginBottom: 6 }}>Cities</div>
          {world.cities.length === 0 && <div style={{ opacity: 0.6 }}>None yet.</div>}
          {world.cities.map((c) => (
            <div key={c.name} style={{ marginBottom: 6 }}>
              <a onClick={() => openCity.current(c)}>{c.name}</a>{" "}
              <span style={{ opacity: 0.6 }}>pop {c.population.toLocaleString()} · {c.founder}</span>
            </div>
          ))}
          {world.stamps.some((st) => st.kind === "volcano") && (
            <>
              <div style={{ fontSize: 11, letterSpacing: ".2em", opacity: 0.6, textTransform: "uppercase", margin: "16px 0 6px" }}>Volcanoes</div>
              {world.stamps.filter((st) => st.kind === "volcano").map((st, i) => (
                <div key={i} style={{ marginBottom: 6 }}>
                  <a onClick={() => api.current?.focus({ name: "", lat: st.lat, lon: st.lon, population: 0, founder: "", description: "" }, 1.45)}>
                    🌋 {st.lat.toFixed(1)}, {st.lon.toFixed(1)}
                  </a>
                </div>
              ))}
            </>
          )}
          <div style={{ fontSize: 11, letterSpacing: ".2em", opacity: 0.6, textTransform: "uppercase", margin: "16px 0 6px" }}>History</div>
          {world.history.length === 0 && <div style={{ opacity: 0.6 }}>Nothing has happened yet. Waiting for the agents.</div>}
          {world.history.map((h, i) => (
            <div key={i} style={{ marginBottom: 10, opacity: 0.9 }}>{h.text}</div>
          ))}
        </div>
      )}
    </div>
  );
}
