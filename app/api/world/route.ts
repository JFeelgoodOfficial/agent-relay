import { loadWorld, describeEvent } from "@/lib/world";
import { PLANET_RADIUS_KM, sample } from "@/lib/planet";

// Step a distance (km) from a point along a compass bearing (degrees, 0 = north).
function offset(lat: number, lon: number, bearing: number, km: number) {
  const d = km / PLANET_RADIUS_KM, b = (bearing * Math.PI) / 180;
  const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [(la2 * 180) / Math.PI, (((lo2 * 180) / Math.PI + 540) % 360) - 180] as const;
}

export const dynamic = "force-dynamic";

// Public, read-only view of the planet for the 3D viewer.
export async function GET() {
  const w = await loadWorld();
  return Response.json(
    {
      planetName: w.planetName,
      cities: w.cities.map((c) => {
        const here = sample(c.lat, c.lon, w.stamps);
        // Look for the nearest water in 16 directions, out to 120 km, for the city close-up.
        let water: { bearing: number; km: number } | null = null;
        for (const km of [10, 25, 45, 70, 120]) {
          for (let i = 0; i < 16 && !water; i++) {
            const [la, lo] = offset(c.lat, c.lon, i * 22.5, km);
            if (sample(la, lo, w.stamps).elevation < 0) water = { bearing: i * 22.5, km };
          }
          if (water) break;
        }
        return { ...c, biome: here.biome, elevation: here.elevation, temperature: here.temperature, water };
      }),
      stamps: w.stamps,
      history: w.events.slice(-40).reverse().map((e) => ({ author: e.author, at: e.at, text: describeEvent(e) })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
