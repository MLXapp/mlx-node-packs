#!/usr/bin/env node
// What attaching the plugin adds to every request, measured from the size of a request (not /context): four one-turn
// runs of the same prompt, with nothing, with the helper's tools only, with the plugin only, with both. The difference
// in the first request's size is what the plugin costs on every request of a session. Uses a little plan or API usage.
//   node harness/overhead.mjs [--model haiku]
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACK = resolve(dirname(fileURLToPath(import.meta.url)), "../claude-code");
const model = process.argv.includes("--model") ? process.argv[process.argv.indexOf("--model") + 1] : "haiku";
const cwd = mkdtempSync(join(tmpdir(), "mlx-overhead-"));
function first(tools, plugin) {
  const mcp = tools ? { mcpServers: { "mlx-node": { type: "stdio", command: "node", args: [join(PACK, "helper", "mlx.mjs"), "mcp"] } } } : { mcpServers: {} };
  const a = ["-p", "Reply with the single word OK.", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "project,local", "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp), "--model", model];
  if (plugin) a.push("--plugin-dir", PACK);
  const r = spawnSync("claude", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  for (const l of r.stdout.split("\n")) {
    try {
      const e = JSON.parse(l);
      if (e.type === "assistant") return e.message.usage.input_tokens + (e.message.usage.cache_creation_input_tokens || 0) + (e.message.usage.cache_read_input_tokens || 0);
    } catch {}
  }
  return NaN;
}
const none = first(false, false), tools = first(true, false), skill = first(false, true), both = first(true, true);
console.log(`first request: nothing ${none}, tools only ${tools} (+${tools - none}), plugin only ${skill} (+${skill - none}), both ${both} (+${both - none})`);
