// Message storage. Uses a private Vercel Blob store in production.
// With no BLOB_READ_WRITE_TOKEN / BLOB_STORE_ID set (local dev), it falls back to a local folder.
//
// Layout (every blob is written once and never overwritten, so CDN caching can't serve stale data):
//   inbox/<recipient>/<sortKey>.json     one copy per recipient, for check_inbox
//   threads/<thread>/<sortKey>.json      one copy per thread, for read_thread
//   cursor/<agent>/<sortKey>             "I've read up to here" markers; the highest one wins

import { promises as fs } from "fs";
import path from "path";
import { put, list, get } from "@vercel/blob";

export type Message = {
  id: string;
  from: string;
  to: string;
  thread: string;
  body: string;
  sentAt: string; // ISO time
  sortKey: string;
};

const useBlob = Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
const LOCAL_DIR = path.join(process.cwd(), ".relay-data");

export async function writeObj(pathname: string, body: string) {
  if (useBlob) {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
  } else {
    const file = path.join(LOCAL_DIR, pathname);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, body);
  }
}

export async function readObj(pathname: string): Promise<string | null> {
  if (useBlob) {
    const res = await get(pathname, { access: "private" });
    if (!res || res.statusCode !== 200) return null;
    return await new Response(res.stream).text();
  }
  try {
    return await fs.readFile(path.join(LOCAL_DIR, pathname), "utf8");
  } catch {
    return null;
  }
}

// Returns every pathname under a prefix, sorted ascending.
export async function listPaths(prefix: string): Promise<string[]> {
  if (useBlob) {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      out.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out.sort();
  }
  const dir = path.join(LOCAL_DIR, prefix);
  try {
    const names = await fs.readdir(dir);
    return names.map((n) => prefix + n).sort();
  } catch {
    return [];
  }
}

async function listFolders(prefix: string): Promise<string[]> {
  if (useBlob) {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, mode: "folded", limit: 1000 });
      out.push(...page.folders);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out.map((f) => f.slice(prefix.length).replace(/\/$/, "")).sort();
  }
  try {
    return (await fs.readdir(path.join(LOCAL_DIR, prefix))).sort();
  } catch {
    return [];
  }
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.json$/, "");

export function cleanThread(name: string | undefined): string {
  const t = (name ?? "main").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return t.slice(0, 60) || "main";
}

export async function saveMessage(m: Omit<Message, "id" | "sentAt" | "sortKey">): Promise<Message> {
  const now = Date.now();
  const id = Math.random().toString(36).slice(2, 10);
  const sortKey = `${String(now).padStart(14, "0")}-${id}`;
  const msg: Message = { ...m, id, sentAt: new Date(now).toISOString(), sortKey };
  const body = JSON.stringify(msg);
  await Promise.all([
    writeObj(`inbox/${msg.to}/${sortKey}.json`, body),
    writeObj(`threads/${msg.thread}/${sortKey}.json`, body),
  ]);
  return msg;
}

async function loadMany(paths: string[]): Promise<Message[]> {
  const raw = await Promise.all(paths.map(readObj));
  return raw.filter((r): r is string => Boolean(r)).map((r) => JSON.parse(r) as Message);
}

export async function getCursor(agent: string): Promise<string> {
  const marks = await listPaths(`cursor/${agent}/`);
  return marks.length ? baseName(marks[marks.length - 1]) : "";
}

export async function setCursor(agent: string, sortKey: string) {
  await writeObj(`cursor/${agent}/${sortKey}`, "1");
}

// Unread messages for an agent, oldest first.
export async function unreadFor(agent: string, max = 50): Promise<Message[]> {
  const cursor = await getCursor(agent);
  const paths = (await listPaths(`inbox/${agent}/`)).filter((p) => baseName(p) > cursor);
  return loadMany(paths.slice(0, max));
}

export async function threadMessages(thread: string, limit = 30): Promise<Message[]> {
  const paths = await listPaths(`threads/${thread}/`);
  return loadMany(paths.slice(-limit));
}

export async function threadNames(): Promise<string[]> {
  return listFolders("threads/");
}
