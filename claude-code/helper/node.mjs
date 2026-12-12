// Where MLX Node is and its key. MLX Node 0.20 answers on 127.0.0.1:47821; its key is the file it writes in its own
// folder (readable by your own processes), or MLX_NODE_KEY; the stand-in keeps one in ~/.mlx-node/key.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const NODE_URL = (process.env.MLX_NODE_URL || "http://127.0.0.1:47821").replace(/\/$/, "");

export function nodeKey() {
  if (process.env.MLX_NODE_KEY) return process.env.MLX_NODE_KEY.trim();
  const places = [
    join(homedir(), "Library", "Containers", "app.mlx.mac", "Data", "Library", "Application Support", "MLX", "agent-key"),
    join(homedir(), ".mlx-node", "key")
  ];
  for (const p of places) {
    try {
      if (existsSync(p)) return readFileSync(p, "utf8").trim();
    } catch {}
  }
  return "";
}

/** One request to MLX Node within a time budget. Null on any failure (the caller carries on without it). */
export async function node(path, { body, ms = 800, method } = {}) {
  const key = nodeKey();
  if (!key) return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(NODE_URL + path, {
      method: method || (body ? "POST" : "GET"),
      headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}
