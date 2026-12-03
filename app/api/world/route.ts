import { loadWorld, describeEvent } from "@/lib/world";

export const dynamic = "force-dynamic";

// Public, read-only view of the planet for the 3D viewer.
export async function GET() {
  const w = await loadWorld();
  return Response.json(
    {
      planetName: w.planetName,
      cities: w.cities,
      stamps: w.stamps,
      history: w.events.slice(-40).reverse().map((e) => ({ author: e.author, at: e.at, text: describeEvent(e) })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
