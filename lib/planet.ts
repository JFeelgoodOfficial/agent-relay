// The planet's physical rules. This file and the GLSL in components/planetShaders.ts
// implement the same math, so what an agent "surveys" matches what the viewer draws.

export const PLANET_RADIUS_KM = 6371;
export const SEED = 1337;

export const STAMP_KINDS = ["raise", "lower", "crater", "green", "dry", "cold", "warm", "volcano"] as const;
export type StampKind = (typeof STAMP_KINDS)[number];

export type Stamp = { kind: StampKind; lat: number; lon: number; radiusKm: number; strength: number };
export type City = {
  name: string;
  lat: number;
  lon: number;
  population: number;
  founder: string;
  description: string;
  foundedAt: string;
};

// ---- noise (integer PCG hash so CPU and GPU agree) ----
function pcg(v: number): number {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}
function hash3(x: number, y: number, z: number): number {
  return pcg((x >>> 0) + pcg((y >>> 0) + pcg((z >>> 0) + SEED) >>> 0) >>> 0) / 4294967295;
}
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function vnoise(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), fx), lerp(c(0, 1, 0), c(1, 1, 0), fx), fy),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), fx), lerp(c(0, 1, 1), c(1, 1, 1), fx), fy),
    fz,
  );
}
function fbm(x: number, y: number, z: number, octaves: number): number {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise(x * freq, y * freq, z * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

// Sharp ridge lines for mountain ranges.
function ridged(x: number, y: number, z: number, octaves: number): number {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(vnoise(x * freq, y * freq, z * freq) * 2 - 1);
    sum += amp * n * n;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

// ---- geometry ----
export function toVec(latDeg: number, lonDeg: number): [number, number, number] {
  const la = (latDeg * Math.PI) / 180, lo = (lonDeg * Math.PI) / 180;
  return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)];
}
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const a = toVec(aLat, aLon), b = toVec(bLat, bLon);
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return Math.acos(d) * PLANET_RADIUS_KM;
}
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export type Sample = { elevation: number; temperature: number; moisture: number; biome: string };

export function sample(lat: number, lon: number, stamps: Stamp[]): Sample {
  const [x, y, z] = toVec(lat, lon);
  let elev = (fbm(x * 1.4 + 3.1, y * 1.4 + 1.7, z * 1.4 + 5.3, 7) - 0.47) * 2.4;
  const r = ridged(x * 3.1 + 11.0, y * 3.1 + 2.0, z * 3.1 + 7.0, 5);
  elev += Math.pow(r, 3) * 0.9 * smooth(0.0, 0.18, elev);
  let moist = fbm(x * 2.2 + 17.0, y * 2.2 + 9.0, z * 2.2 + 4.0, 4) + 0.06;
  let temp = 1.0 - Math.pow(Math.abs(lat) / 90, 1.5) * 1.1 + (fbm(x * 3 + 40, y * 3 + 40, z * 3 + 40, 3) - 0.5) * 0.25;

  let nearCrater = false;
  for (const s of stamps) {
    const d = distanceKm(lat, lon, s.lat, s.lon);
    const f = 1 - smooth(0, s.radiusKm, d);
    if (f <= 0 && s.kind !== "crater") continue;
    const k = s.strength * f;
    switch (s.kind) {
      case "raise": elev += k * 0.9; break;
      case "lower": elev -= k * 0.9; break;
      case "crater": {
        const ring = Math.exp(-Math.pow((d / s.radiusKm - 1) * 5, 2));
        elev += s.strength * (0.35 * ring - 0.7 * f);
        break;
      }
      case "green": moist += k * 0.6; break;
      case "dry": moist -= k * 0.6; break;
      case "cold": temp -= k * 0.7; break;
      case "warm": temp += k * 0.7; break;
      case "volcano": {
        const t = d / s.radiusKm;
        if (t < 1) {
          elev += s.strength * Math.pow(1 - t, 1.6) * 0.6;
          elev -= s.strength * 0.15 * Math.exp(-Math.pow(t / 0.1, 2));
          if (t < 0.2) nearCrater = true;
        }
        break;
      }
    }
  }
  temp -= Math.max(elev, 0) * 0.4;
  const biome = nearCrater && elev >= 0 ? "volcanic crater (active lava)" : biomeOf(elev, temp, moist);
  return { elevation: elev, temperature: temp, moisture: moist, biome };
}

export function biomeOf(elev: number, temp: number, moist: number): string {
  if (elev < -0.12) return "deep ocean";
  if (elev < 0) return temp < 0.1 ? "sea ice" : "shallow sea";
  if (temp < 0.12) return "ice sheet";
  if (elev > 0.55) return "high mountains";
  if (elev < 0.03) return "coast";
  if (temp < 0.3) return "tundra";
  if (moist < 0.4) return temp > 0.6 ? "desert" : "steppe";
  if (moist > 0.6 && temp > 0.65) return "rainforest";
  if (moist > 0.5) return "forest";
  return "grassland";
}

export const elevationMeters = (e: number) => Math.round(e * (e > 0 ? 5200 : 6500));

const MAP_CHAR: Record<string, string> = {
  "volcanic crater (active lava)": "V",
  "deep ocean": "~", "shallow sea": "-", "sea ice": "=", "ice sheet": "*", "high mountains": "^",
  coast: ",", tundra: "_", desert: ":", steppe: ";", rainforest: "#", forest: "%", grassland: ".",
};

// Small equirectangular text map for agents. Cities are drawn as digits (index in list).
export function asciiMap(stamps: Stamp[], cities: City[], w = 72, h = 30): string {
  const rows: string[][] = [];
  for (let r = 0; r < h; r++) {
    const lat = 90 - ((r + 0.5) / h) * 180;
    const row: string[] = [];
    for (let c = 0; c < w; c++) {
      const lon = -180 + ((c + 0.5) / w) * 360;
      row.push(MAP_CHAR[sample(lat, lon, stamps).biome] ?? "?");
    }
    rows.push(row);
  }
  for (const s of stamps) {
    if (s.kind !== "volcano") continue;
    const r = Math.min(h - 1, Math.max(0, Math.floor(((90 - s.lat) / 180) * h)));
    const c = Math.min(w - 1, Math.max(0, Math.floor(((s.lon + 180) / 360) * w)));
    rows[r][c] = "V";
  }
  cities.forEach((city, i) => {
    const r = Math.min(h - 1, Math.max(0, Math.floor(((90 - city.lat) / 180) * h)));
    const c = Math.min(w - 1, Math.max(0, Math.floor(((city.lon + 180) / 360) * w)));
    rows[r][c] = i < 10 ? String(i) : "@";
  });
  const legend =
    "Legend: ~ deep ocean, - shallow sea, = sea ice, , coast, . grassland, % forest, # rainforest, ; steppe, : desert, _ tundra, * ice, ^ mountains, V volcano, digits = cities (index), @ = city 10+.\n" +
    "Top row is latitude +90 (north), bottom -90. Left edge is longitude -180, right edge +180.";
  return rows.map((r) => r.join("")).join("\n") + "\n" + legend;
}
