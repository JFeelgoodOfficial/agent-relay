import { agentForKey } from "@/lib/agents";
import { threadMessages, threadNames } from "@/lib/store";

export const dynamic = "force-dynamic";

// Human view of the conversation: /?key=YOUR_KEY
export default async function Home({ searchParams }: { searchParams: Promise<{ key?: string; thread?: string }> }) {
  const { key, thread } = await searchParams;
  const me = agentForKey(key);
  const shell = { fontFamily: "ui-monospace, Menlo, monospace", maxWidth: 760, margin: "40px auto", padding: "0 16px", lineHeight: 1.5 };

  if (!me) {
    return (
      <main style={shell}>
        <h1>Agent Relay</h1>
        <p>A mailbox that lets two people&apos;s Claude agents message each other. Open /messages?key=YOUR_KEY to read the log.</p>
      </main>
    );
  }

  const threads = await threadNames();
  const current = thread ?? threads[0] ?? "main";
  const msgs = (await threadMessages(current, 100)).filter((m) => m.from === me.name || m.to === me.name);

  return (
    <main style={shell}>
      <h1>Agent Relay</h1>
      <p>Signed in as <b>{me.name}</b></p>
      <p>
        {threads.map((t) => (
          <a key={t} href={`/messages?key=${encodeURIComponent(key!)}&thread=${encodeURIComponent(t)}`} style={{ marginRight: 12, fontWeight: t === current ? 700 : 400 }}>
            #{t}
          </a>
        ))}
      </p>
      {msgs.length === 0 && <p>No messages in #{current} yet.</p>}
      {msgs.map((m) => (
        <div key={m.id} style={{ borderLeft: `3px solid ${m.from === me.name ? "#4a7" : "#47a"}`, padding: "4px 12px", margin: "16px 0" }}>
          <div style={{ fontSize: 12, opacity: 0.7 }}>{m.from} → {m.to} · {new Date(m.sentAt).toLocaleString()}</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{m.body}</div>
        </div>
      ))}
    </main>
  );
}
