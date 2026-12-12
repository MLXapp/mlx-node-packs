#!/usr/bin/env node
// Stand-in for MLX Node 0.20's local port (master plan §0), so the pack and the measurement run before the app ships.
// Same address, same key rule, same answers: the Mac's model (chat completions, passed to a stock OpenAI-format server
// such as `mlx_lm.server`), the trim service, the meter. Loopback only. No tools here: those live in the pack's helper.
//   MODEL_URL=http://127.0.0.1:8080/v1 MODEL_NAME=<id> node standin/server.mjs        (PORT 47821)
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { trimText } from "../claude-code/helper/trim-rules.mjs";

const PORT = Number(process.env.PORT || 47821);
const HOME = process.env.MLX_NODE_HOME || join(homedir(), ".mlx-node");
const MODEL_URL = (process.env.MODEL_URL || "").replace(/\/$/, "");
const MODEL_NAME = process.env.MODEL_NAME || "default";
mkdirSync(HOME, { recursive: true, mode: 0o700 });

function key() {
  if (process.env.MLX_NODE_KEY) return process.env.MLX_NODE_KEY;
  const p = join(HOME, "key");
  if (!existsSync(p)) writeFileSync(p, "mlxk_" + randomBytes(24).toString("base64url") + "\n", { mode: 0o600 });
  return readFileSync(p, "utf8").trim();
}
const KEY = key();
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);

// the meter: what the helper reports (requests, generated, keptOut, trims), per UTC day
const METER = join(HOME, "node-meter.json");
let meter = {};
try {
  meter = JSON.parse(readFileSync(METER, "utf8"));
} catch {}
const today = () => new Date().toISOString().slice(0, 10);
function add(counts) {
  const d = (meter[today()] ??= { requests: 0, generated: 0, keptOut: 0, trims: 0 });
  for (const k of Object.keys(d)) if (Number.isFinite(counts[k]) && counts[k] > 0) d[k] += Math.min(counts[k], 1e9);
  try {
    writeFileSync(METER, JSON.stringify(meter));
  } catch {}
}
function total() {
  const t = { requests: 0, generated: 0, keptOut: 0, trims: 0 };
  for (const d of Object.values(meter)) for (const k of Object.keys(t)) t[k] += d[k] ?? 0;
  return t;
}

/** The rules every request meets: loopback Host only, no web page, the key. */
export function refusal(req) {
  if (!HOSTS.has(String(req.headers.host ?? ""))) return [421, "wrong host"];
  if (req.headers.origin || ["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"] ?? ""))) return [403, "web pages can't call MLX Node"];
  if (String(req.headers.authorization ?? "") !== `Bearer ${KEY}`) return [401, "missing or wrong key"];
  return null;
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
async function body(req, max = 8_000_000) {
  const parts = [];
  let n = 0;
  for await (const c of req) {
    if ((n += c.length) > max) throw new Error("too large");
    parts.push(c);
  }
  const s = Buffer.concat(parts).toString("utf8");
  return s ? JSON.parse(s) : {};
}

const server = createServer(async (req, res) => {
  const no = refusal(req);
  if (no) return send(res, no[0], { error: no[1] });
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  try {
    if (path === "/status" && req.method === "GET") return send(res, 200, { ok: true, model: MODEL_URL ? MODEL_NAME : null, meter: { today: meter[today()] ?? null, total: total(), estimated: true } });
    if (path === "/v1/meter" && req.method === "POST") {
      add(await body(req, 10_000));
      return send(res, 200, { ok: true });
    }
    if (path === "/v1/trim" && req.method === "POST") {
      const b = await body(req);
      const r = trimText(b.text);
      return send(res, 200, r.trimmed ? { trimmed: true, text: r.text, before: r.before, after: r.after } : { trimmed: false });
    }
    if (path === "/v1/chat/completions" && req.method === "POST") {
      if (!MODEL_URL) return send(res, 503, { error: "no model loaded" });
      const b = await body(req);
      b.model = MODEL_NAME; // the owner's model, whatever the caller named
      const r = await fetch(MODEL_URL + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" });
      if (r.body) for await (const c of r.body) res.write(c);
      return res.end();
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 400, { error: String(e?.message || e) });
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`MLX Node stand-in on http://127.0.0.1:${PORT} (model: ${MODEL_URL ? MODEL_NAME : "none"})`));
