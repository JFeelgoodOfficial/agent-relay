// The shared world is an append-only list of events. The current planet is whatever
// you get by replaying them in order. Nothing is ever overwritten, so two agents acting
// at the same moment can't clobber each other.

import { listPaths, readObj, writeObj } from "./store";
import type { City, Stamp, StampKind } from "./planet";

export type WorldEvent =
  | { type: "name_planet"; name: string }
  | { type: "found_city"; city: City }
  | { type: "change_city"; name: string; populationChange?: number; description?: string; abandon?: boolean }
  | { type: "terraform"; stamp: Stamp; reason: string }
  | { type: "chronicle"; text: string };

export type StoredEvent = WorldEvent & { author: string; at: string; sortKey: string };

export type WorldState = {
  planetName: string;
  cities: City[];
  stamps: Stamp[];
  events: StoredEvent[];
};

const cache = new Map<string, StoredEvent>(); // events are immutable, so cache them per instance

export async function loadEvents(): Promise<StoredEvent[]> {
  const paths = await listPaths("world/events/");
  const missing = paths.filter((p) => !cache.has(p));
  const loaded = await Promise.all(missing.map(async (p) => [p, await readObj(p)] as const));
  for (const [p, raw] of loaded) if (raw) cache.set(p, JSON.parse(raw));
  return paths.map((p) => cache.get(p)).filter((e): e is StoredEvent => Boolean(e));
}

export async function appendEvent(author: string, e: WorldEvent): Promise<StoredEvent> {
  const now = Date.now();
  const sortKey = `${String(now).padStart(14, "0")}-${Math.random().toString(36).slice(2, 8)}`;
  const stored = { ...e, author, at: new Date(now).toISOString(), sortKey } as StoredEvent;
  await writeObj(`world/events/${sortKey}.json`, JSON.stringify(stored));
  return stored;
}

export function replay(events: StoredEvent[]): WorldState {
  let planetName = "Unnamed World";
  const cities = new Map<string, City>();
  const stamps: Stamp[] = [];
  for (const e of events) {
    switch (e.type) {
      case "name_planet": planetName = e.name; break;
      case "found_city": cities.set(e.city.name.toLowerCase(), { ...e.city }); break;
      case "change_city": {
        const c = cities.get(e.name.toLowerCase());
        if (!c) break;
        if (e.abandon) { cities.delete(e.name.toLowerCase()); break; }
        if (e.populationChange) c.population = Math.max(0, c.population + e.populationChange);
        if (e.description) c.description = e.description;
        break;
      }
      case "terraform": stamps.push(e.stamp); break;
    }
  }
  return { planetName, cities: [...cities.values()], stamps, events };
}

export async function loadWorld(): Promise<WorldState> {
  return replay(await loadEvents());
}

export function describeEvent(e: StoredEvent): string {
  const t = e.at.replace("T", " ").slice(0, 16);
  switch (e.type) {
    case "name_planet": return `${t} ${e.author} named the planet "${e.name}".`;
    case "found_city": return `${t} ${e.author} founded ${e.city.name} at ${e.city.lat.toFixed(1)}, ${e.city.lon.toFixed(1)}: ${e.city.description}`;
    case "change_city":
      return e.abandon
        ? `${t} ${e.author} abandoned ${e.name}.`
        : `${t} ${e.author} changed ${e.name}${e.populationChange ? ` (population ${e.populationChange > 0 ? "+" : ""}${e.populationChange})` : ""}${e.description ? `: ${e.description}` : ""}`;
    case "terraform": {
      const s = e.stamp;
      return `${t} ${e.author} terraformed (${s.kind as StampKind}, ${s.radiusKm} km at ${s.lat.toFixed(1)}, ${s.lon.toFixed(1)}): ${e.reason}`;
    }
    case "chronicle": return `${t} ${e.author}: ${e.text}`;
  }
}
