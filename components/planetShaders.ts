// GLSL port of lib/planet.ts. Keep the two in sync.

export const MAX_STAMPS = 128;
export const MAX_CITIES = 120;
export const MAX_VOLCANOES = 16;

const NOISE = /* glsl */ `
uint pcg(uint v){ uint state = v * 747796405u + 2891336453u; uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u; return (word >> 22u) ^ word; }
float hash3(ivec3 c){ return float(pcg(uint(c.x) + pcg(uint(c.y) + pcg(uint(c.z) + 1337u)))) / 4294967295.0; }
float fade(float t){ return t*t*t*(t*(t*6.0-15.0)+10.0); }
float vnoise(vec3 p){
  vec3 i = floor(p); vec3 f = p - i; ivec3 c = ivec3(i);
  float fx = fade(f.x), fy = fade(f.y), fz = fade(f.z);
  float a = mix(mix(hash3(c), hash3(c+ivec3(1,0,0)), fx), mix(hash3(c+ivec3(0,1,0)), hash3(c+ivec3(1,1,0)), fx), fy);
  float b = mix(mix(hash3(c+ivec3(0,0,1)), hash3(c+ivec3(1,0,1)), fx), mix(hash3(c+ivec3(0,1,1)), hash3(c+ivec3(1,1,1)), fx), fy);
  return mix(a, b, fz);
}
float fbm(vec3 p, int oct){
  float s = 0.0, amp = 0.5, fr = 1.0, n = 0.0;
  for (int i = 0; i < 9; i++){ if (i >= oct) break; s += amp * vnoise(p * fr); n += amp; amp *= 0.5; fr *= 2.03; }
  return s / n;
}
float ridged(vec3 p, int oct){
  float s = 0.0, amp = 0.5, fr = 1.0, n = 0.0;
  for (int i = 0; i < 7; i++){ if (i >= oct) break; float v = 1.0 - abs(vnoise(p * fr) * 2.0 - 1.0); s += amp * v * v; n += amp; amp *= 0.5; fr *= 2.1; }
  return s / n;
}
`;

// Full-screen pass that turns lat/lon into terrain. Mode 0 writes albedo + elevation,
// mode 1 writes night-light intensity, temperature and moisture.
export const bakeVertex = /* glsl */ `
out vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const bakeFragment = /* glsl */ `
precision highp float; precision highp int;
in vec2 vUv;
out vec4 outColor;
uniform int uMode;
uniform int uStampCount;
// Stamps and cities come in as small float textures, not uniform arrays: phone GPUs
// (e.g. Adreno 650) allow only 256 uniform vectors per shader.
uniform highp sampler2D uStampTex;  // row 0: xyz = center, w = radius km; row 1: x = kind, y = strength
uniform int uCityCount;
uniform highp sampler2D uCityTex;   // row 0: xyz = center, w = population
const float R = 6371.0;
${NOISE}

// lava = glow from volcanoes, basalt = dark volcanic rock (0..1)
vec3 terrain(vec3 p, float latDeg, out float gLava, out float gBasalt){
  gLava = 0.0; gBasalt = 0.0;
  float elev = (fbm(p * 1.4 + vec3(3.1, 1.7, 5.3), 7) - 0.47) * 2.4;
  float r = ridged(p * 3.1 + vec3(11.0, 2.0, 7.0), 5);
  elev += pow(r, 3.0) * 0.9 * smoothstep(0.0, 0.18, elev);
  float moist = fbm(p * 2.2 + vec3(17.0, 9.0, 4.0), 4) + 0.06;
  float temp = 1.0 - pow(abs(latDeg) / 90.0, 1.5) * 1.1 + (fbm(p * 3.0 + vec3(40.0), 3) - 0.5) * 0.25;
  for (int i = 0; i < ${MAX_STAMPS}; i++){
    if (i >= uStampCount) break;
    vec4 a = texelFetch(uStampTex, ivec2(i, 0), 0); vec4 b = texelFetch(uStampTex, ivec2(i, 1), 0);
    float d = acos(clamp(dot(p, a.xyz), -1.0, 1.0)) * R;
    float f = 1.0 - smoothstep(0.0, a.w, d);
    float k = b.y * f; int kind = int(b.x + 0.5);
    if (kind == 0) elev += k * 0.9;
    else if (kind == 1) elev -= k * 0.9;
    else if (kind == 2) { float ring = exp(-pow((d / a.w - 1.0) * 5.0, 2.0)); elev += b.y * (0.35 * ring - 0.7 * f); }
    else if (kind == 3) moist += k * 0.6;
    else if (kind == 4) moist -= k * 0.6;
    else if (kind == 5) temp -= k * 0.7;
    else if (kind == 6) temp += k * 0.7;
    else if (kind == 7) {
      float t = d / a.w;
      if (t < 1.0) {
        elev += b.y * pow(1.0 - t, 1.6) * 0.6;
        elev -= b.y * 0.15 * exp(-pow(t / 0.1, 2.0));
        float core = exp(-pow(t / 0.13, 2.0));
        // lava rivers: thin ridged lines of noise, fading down the slope
        float river = 1.0 - abs(fbm(p * 70.0 + a.xyz * 50.0, 4) * 2.0 - 1.0);
        float flows = (1.0 - smoothstep(0.1, 0.75, t)) * smoothstep(0.86, 0.97, river);
        gLava += b.y * (core * 2.2 + flows * 1.4);
        gBasalt = max(gBasalt, min(1.0, b.y * 1.2) * (1.0 - smoothstep(0.2, 1.0, t)));
      }
    }
  }
  temp -= max(elev, 0.0) * 0.4;
  return vec3(elev, temp, moist);
}

vec3 landColor(vec3 p, float elev, float temp, float moist){
  vec3 desert = vec3(0.55, 0.43, 0.29), steppe = vec3(0.38, 0.36, 0.24), grass = vec3(0.16, 0.24, 0.09);
  vec3 forest = vec3(0.06, 0.15, 0.05), jungle = vec3(0.04, 0.14, 0.04), tundra = vec3(0.36, 0.34, 0.29);
  vec3 rock = vec3(0.24, 0.21, 0.19), snow = vec3(0.92, 0.94, 0.97), sand = vec3(0.70, 0.63, 0.47);
  float detail = fbm(p * 38.0, 4);
  float m = moist + (detail - 0.5) * 0.12;
  vec3 c = mix(desert, steppe, smoothstep(0.30, 0.44, m));
  c = mix(c, grass, smoothstep(0.40, 0.52, m));
  c = mix(c, mix(forest, jungle, smoothstep(0.6, 0.75, temp)), smoothstep(0.50, 0.64, m));
  c = mix(c, desert * 1.08, smoothstep(0.55, 0.8, temp) * (1.0 - smoothstep(0.32, 0.45, m)));
  c = mix(c, tundra, 1.0 - smoothstep(0.22, 0.34, temp));
  c = mix(c, rock, smoothstep(0.32, 0.6, elev + (detail - 0.5) * 0.15));
  c = mix(sand, c, smoothstep(0.0, 0.025, elev));
  float snowAmt = max(1.0 - smoothstep(0.06, 0.15, temp + (detail - 0.5) * 0.08), smoothstep(0.62, 0.8, elev + (detail - 0.5) * 0.2));
  c = mix(c, snow, snowAmt);
  return c * (0.82 + 0.36 * detail);
}

// Textures are plain 8-bit (works on every phone). Elevation is split across two
// channels for precision: e01 = hi + lo / 255, elevation = e01 * 4 - 1.5.
vec2 encodeElev(float elev){
  float s = clamp((elev + 1.5) / 4.0, 0.0, 1.0) * 255.0;
  return vec2(floor(s) / 255.0, fract(s));
}

void main(){
  float lon = (vUv.x * 2.0 - 1.0) * 3.14159265;
  float lat = (vUv.y - 0.5) * 3.14159265;
  vec3 p = vec3(cos(lat) * cos(lon), sin(lat), -cos(lat) * sin(lon));
  float latDeg = degrees(lat);

  if (uMode == 1) {
    float light = 0.0;
    for (int i = 0; i < ${MAX_CITIES}; i++){
      if (i >= uCityCount) break;
      vec4 c = texelFetch(uCityTex, ivec2(i, 0), 0);
      float d = acos(clamp(dot(p, c.xyz), -1.0, 1.0)) * R;
      float size = 40.0 + 28.0 * log(1.0 + c.w / 1000.0);
      float core = exp(-pow(d / size, 2.0));
      float sprawl = exp(-pow(d / (size * 2.6), 2.0)) * smoothstep(0.55, 0.75, vnoise(p * 900.0));
      light += (core * 1.2 + sprawl * 0.6) * (0.35 + 0.18 * log(1.0 + c.w / 1000.0));
    }
    float lavaA, basaltA;
    vec3 t = terrain(p, latDeg, lavaA, basaltA);
    outColor = vec4(clamp(light / 2.0, 0.0, 1.0), clamp((t.y + 0.5) / 2.0, 0.0, 1.0), encodeElev(t.x).y, clamp(lavaA / 4.0, 0.0, 1.0));
    return;
  }

  float gLava, gBasalt;
  vec3 t = terrain(p, latDeg, gLava, gBasalt);
  float elev = t.x, temp = t.y, moist = t.z;
  vec3 col;
  if (elev < 0.0) {
    vec3 deep = vec3(0.004, 0.018, 0.055), shallow = vec3(0.02, 0.11, 0.17);
    col = mix(shallow, deep, smoothstep(0.0, 0.18, -elev));
    col = mix(col, vec3(0.75, 0.82, 0.88), 1.0 - smoothstep(0.02, 0.1, temp)); // sea ice
  } else {
    col = landColor(p, elev, temp, moist);
    col = mix(col, vec3(0.06, 0.055, 0.055) * (0.8 + 0.4 * fbm(p * 90.0, 3)), clamp(gBasalt, 0.0, 1.0) * 0.85);
  }
  outColor = vec4(sqrt(clamp(col, 0.0, 1.0)), encodeElev(elev).x);
}
`;

const LATLON_UV = /* glsl */ `
vec2 toUv(vec3 p){ float lon = atan(-p.z, p.x); float lat = asin(clamp(p.y, -1.0, 1.0)); return vec2(lon / 6.2831853 + 0.5, lat / 3.14159265 + 0.5); }
`;

export const surfaceVertex = /* glsl */ `
out vec3 vPos;
void main(){ vPos = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

export const surfaceFragment = /* glsl */ `
precision highp float; precision highp int;
in vec3 vPos;
out vec4 outColor;
uniform sampler2D uAlbedo;   // rgb sqrt(albedo), a elevation high byte
uniform sampler2D uExtra;    // r city light / 2, g (temperature + 0.5) / 2, b elevation low byte, a lava / 4
uniform vec2 uTexel;
uniform vec3 uSun;           // object space
uniform vec3 uCam;           // object space
uniform float uTime;
uniform float uHasLava;      // 0 when there are no volcanoes, so lava can never show by accident
${LATLON_UV}
${NOISE}

float elevAt(vec2 uv){ return (texture(uAlbedo, uv).a + texture(uExtra, uv).b / 255.0) * 4.0 - 1.5; }

void main(){
  vec3 n = normalize(vPos);
  vec2 uv = toUv(n);
  vec4 A = texture(uAlbedo, uv);
  vec4 X = texture(uExtra, uv);
  A.rgb *= A.rgb;
  float cityLight = X.r * 2.0, tempV = X.g * 2.0 - 0.5, lavaV = X.a * 4.0;
  float elev = elevAt(uv);
  bool water = elev < 0.0;

  // terrain relief from the baked height map
  float lat = asin(n.y), lon = atan(-n.z, n.x);
  float hE = max(elevAt(uv + vec2(uTexel.x, 0.0)), 0.0) - max(elevAt(uv - vec2(uTexel.x, 0.0)), 0.0);
  float hN = max(elevAt(uv + vec2(0.0, uTexel.y)), 0.0) - max(elevAt(uv - vec2(0.0, uTexel.y)), 0.0);
  vec3 east = normalize(vec3(-sin(lon), 0.0, -cos(lon)));
  vec3 north = normalize(vec3(-sin(lat) * cos(lon), cos(lat), sin(lat) * sin(lon)));
  float relief = 1.3;
  vec3 N = water ? n : normalize(n - relief * (hE / max(cos(lat), 0.05) * east + hN * north) * 6.0);

  vec3 L = normalize(uSun);
  vec3 V = normalize(uCam - n);
  float ndl = dot(N, L);
  float day = smoothstep(-0.08, 0.25, dot(n, L));
  float diffuse = max(ndl, 0.0);

  float fine = fbm(n * 260.0, 3);
  vec3 albedo = water ? A.rgb : A.rgb * (0.86 + 0.28 * fine);
  vec3 col = albedo * (diffuse * 1.35 + 0.03);

  if (water) {
    vec3 H = normalize(L + V);
    float waves = fbm(n * 220.0, 3);
    float spec = pow(max(dot(n, H), 0.0), 140.0 + waves * 120.0) * 2.4;
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    col += vec3(1.0, 0.92, 0.78) * spec * day * (1.0 - smoothstep(0.02, 0.1, tempV) * 0.9);
    col += vec3(0.08, 0.16, 0.28) * fres * day * 0.6;
  }

  // atmospheric haze toward the limb on the day side
  float limb = pow(1.0 - max(dot(n, V), 0.0), 2.5);
  col = mix(col, vec3(0.32, 0.55, 0.95) * (0.15 + diffuse), limb * 0.55 * day);
  // warm glow along the terminator
  col += vec3(0.5, 0.22, 0.08) * exp(-pow(dot(n, L) * 7.0, 2.0)) * 0.05;

  // city lights on the night side
  float night = 1.0 - smoothstep(-0.2, 0.08, dot(n, L));
  float flicker = 0.8 + 0.4 * vnoise(n * 1400.0);
  col += vec3(1.0, 0.62, 0.28) * cityLight * night * flicker * 1.6;
  // cities faintly visible by day
  col = mix(col, vec3(0.42, 0.40, 0.38) * diffuse, clamp(cityLight, 0.0, 1.0) * 0.25 * day);

  // lava: glows by day, blazes at night, flickers slowly
  float lava = lavaV * uHasLava;
  float pulse = 0.8 + 0.2 * sin(uTime * 1.7 + n.x * 40.0) + 0.15 * vnoise(n * 300.0 + vec3(uTime * 0.3));
  col += vec3(1.0, 0.28, 0.03) * lava * pulse * (0.5 + 2.5 * night);

  outColor = vec4(col, 1.0);
}
`;

export const cloudFragment = /* glsl */ `
precision highp float; precision highp int;
in vec3 vPos;
out vec4 outColor;
uniform vec3 uSun;
uniform float uTime;
uniform float uCloudRot;      // clouds' rotation relative to the planet
uniform int uVolcCount;
uniform vec4 uVolc[${MAX_VOLCANOES}]; // xyz = position on planet, w = radius in radians
${NOISE}
float gClear = 1.0; // 0 near volcanoes: their heat keeps the sky open
float plumes(vec3 n){
  gClear = 1.0;
  // back into planet space
  float c0 = cos(uCloudRot), s0 = sin(uCloudRot);
  vec3 q = vec3(c0 * n.x + s0 * n.z, n.y, -s0 * n.x + c0 * n.z);
  float total = 0.0;
  for (int i = 0; i < ${MAX_VOLCANOES}; i++){
    if (i >= uVolcCount) break;
    vec3 v = uVolc[i].xyz;
    vec3 e = normalize(cross(vec3(0.0, 1.0, 0.0), v) + vec3(1e-4));
    vec3 nn = cross(v, e);
    vec3 r = q - v;
    float rad = uVolc[i].w;
    gClear = min(gClear, smoothstep(rad * 0.3, rad * 1.0, length(r)));
    float a = dot(r, e), b = dot(r, nn);
    float w = rad * 0.12 + max(a, 0.0) * 0.3;
    float body = exp(-pow(b / w, 2.0)) * smoothstep(rad * 0.05, rad * 0.35, a) * (1.0 - smoothstep(rad * 1.2, rad * 3.5, a));
    float puff = fbm(q * 90.0 - e * uTime * 0.02, 4);
    total += body * smoothstep(0.35, 0.65, puff) * 0.8;
  }
  return clamp(total, 0.0, 1.0);
}
void main(){
  vec3 n = normalize(vPos);
  float a = sin(uTime * 0.004), c = cos(uTime * 0.004);
  vec3 q = vec3(c * n.x - a * n.z, n.y, a * n.x + c * n.z);
  float lat = abs(n.y);
  vec3 warp = vec3(fbm(q * 2.0 + vec3(uTime * 0.01), 3), fbm(q * 2.0 + vec3(7.0), 3), 0.0) * 0.6;
  float d = fbm(q * 3.2 + warp, 7);
  float band = 0.55 + 0.1 * cos(lat * 12.0);   // more cloud in storm belts
  float alpha = smoothstep(band - 0.03, band + 0.2, d);
  float day = smoothstep(-0.15, 0.3, dot(n, normalize(uSun)));
  vec3 col = vec3(1.0) * (0.04 + 1.15 * max(dot(n, normalize(uSun)), 0.0));
  float smoke = plumes(n);
  alpha *= gClear;
  col = mix(col, vec3(0.55, 0.52, 0.5) * (0.05 + 1.1 * max(dot(n, normalize(uSun)), 0.0)), smoke);
  alpha = max(alpha, smoke);
  outColor = vec4(col, alpha * (0.25 + 0.75 * day) * 0.92);
}
`;

export const atmosphereVertex = /* glsl */ `
out vec3 vNormalW;
out vec3 vPosW;
void main(){
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vPosW = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vPosW, 1.0);
}
`;

export const atmosphereFragment = /* glsl */ `
precision highp float;
in vec3 vNormalW;
in vec3 vPosW;
out vec4 outColor;
uniform vec3 uSunW;
uniform vec3 uCamW;
void main(){
  // Distance of the view ray's closest approach to the planet centre decides how much air we look through.
  vec3 dir = normalize(vPosW - uCamW);
  float t = dot(-uCamW, dir);
  vec3 pc = uCamW + dir * t;
  float b = length(pc);
  float h = max(b - 1.0, 0.0);
  float density = exp(-h / 0.018) * (1.0 - smoothstep(1.0, 1.06, b));
  float sun = dot(normalize(pc), normalize(uSunW));
  float lit = smoothstep(-0.3, 0.35, sun);
  vec3 blue = vec3(0.28, 0.52, 1.0), dusk = vec3(1.0, 0.42, 0.16);
  vec3 col = mix(dusk, blue, smoothstep(-0.05, 0.4, sun));
  float a = density * lit;
  outColor = vec4(col * a * 1.8, a);
}
`;
