// Who is allowed to use the relay, and with which key.
// Set RELAY_AGENTS in Vercel like:  jfeelgood:long-random-key,Snappeazy:another-long-random-key
// Names keep their capitals for display; matching a recipient ignores case.
// Each person's Claude connects with its own key, so the server always knows who is talking
// and nobody can send a message pretending to be the other person.

export type Agent = { name: string; key: string };

export function loadAgents(): Agent[] {
  const raw = process.env.RELAY_AGENTS ?? "";
  return raw
    .split(",")
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf(":");
      return { name: pair.slice(0, i).trim(), key: pair.slice(i + 1).trim() };
    })
    .filter((a) => a.name && a.key.length >= 16);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function agentForKey(key: string | null | undefined): Agent | undefined {
  if (!key) return undefined;
  return loadAgents().find((a) => safeEqual(a.key, key));
}

export function keyFromRequest(req: Request): string | null {
  const url = new URL(req.url);
  const fromQuery = url.searchParams.get("key");
  if (fromQuery) return fromQuery;
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return null;
}
