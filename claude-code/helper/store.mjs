// Originals kept on this Mac for 24 hours behind an id, and the meter (plan §3 part C). Plain files under ~/.mlx-node.
// The meter is kept here and also reported to MLX Node, which shows it.
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";


export const HOME = process.env.MLX_NODE_HOME || join(homedir(), ".mlx-node");
const ORIG = join(HOME, "originals");
const KEEP_MS = 24 * 3600_000;
mkdirSync(ORIG, { recursive: true, mode: 0o700 });

export function keep(text) {
  const id = "o_" + randomBytes(9).toString("base64url");
  writeFileSync(join(ORIG, id), String(text), { mode: 0o600 });
  return id;
}

export function original(id) {
  if (!/^o_[A-Za-z0-9_-]{12}$/.test(String(id))) return null;
  const p = join(ORIG, id);
  if (!existsSync(p)) return null;
  if (Date.now() - statSync(p).mtimeMs > KEEP_MS) {
    rmSync(p, { force: true });
    return null;
  }
  return readFileSync(p, "utf8");
}

export function sweep() {
  for (const f of readdirSync(ORIG)) {
    try {
      if (Date.now() - statSync(join(ORIG, f)).mtimeMs > KEEP_MS) rmSync(join(ORIG, f), { force: true });
    } catch {}
  }
}

// ---- the meter: per UTC day, requests handled, tokens generated, tokens kept out of the agent's context
const METER = join(HOME, "meter.json");
let meter = {};
try {
  meter = JSON.parse(readFileSync(METER, "utf8"));
} catch {}
const today = () => new Date().toISOString().slice(0, 10);
export function count(field, n = 1) {
  if (!n) return;
  const d = (meter[today()] ??= { requests: 0, generated: 0, keptOut: 0, trims: 0 });
  d[field] = (d[field] ?? 0) + n;
  try {
    writeFileSync(METER, JSON.stringify(meter));
  } catch {}
  pending[field] = (pending[field] ?? 0) + n;
}
// counts not yet reported to MLX Node; flushed by the helper (best effort, never blocks)
const pending = {};
export function takePending() {
  const out = { ...pending };
  for (const k of Object.keys(pending)) delete pending[k];
  return out;
}
export function meterView() {
  const total = { requests: 0, generated: 0, keptOut: 0, trims: 0 };
  for (const d of Object.values(meter)) for (const k of Object.keys(total)) total[k] += d[k] ?? 0;
  return { today: meter[today()] ?? { requests: 0, generated: 0, keptOut: 0, trims: 0 }, total, estimated: true };
}
