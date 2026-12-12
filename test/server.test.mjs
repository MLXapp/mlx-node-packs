// End to end: the helper's hooks (rules, no MLX Node needed), its tool server over stdio, and the stand-in for
// MLX Node's port with a fake model behind it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HELPER = join(here, "../claude-code/helper/mlx.mjs");
const PORT = 47000 + Math.floor(Math.random() * 900);
const MPORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = "mlxk_test_key";
const home = mkdtempSync(join(tmpdir(), "mlxnode-"));
const env = { ...process.env, PORT: String(PORT), MLX_NODE_KEY: KEY, MLX_NODE_HOME: home, MLX_NODE_URL: BASE, MODEL_URL: `http://127.0.0.1:${MPORT}/v1`, MODEL_NAME: "fake-model" };
let srv, fake;

before(async () => {
  // a fake model server: answers every chat with the last line of the prompt it was given
  fake = createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    const j = JSON.parse(b);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: `FAKE ANSWER (${j.model}): see src/retry.js:1` } }], usage: { completion_tokens: 9 } }));
  }).listen(MPORT, "127.0.0.1");
  srv = spawn(process.execPath, [join(here, "../standin/server.mjs")], { env, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(BASE + "/status");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});
after(() => {
  srv?.kill();
  fake?.close();
});

const call = (path, body, headers = {}) =>
  fetch(BASE + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });

test("the stand-in refuses no key, a wrong key, a web page and a foreign Host", async () => {
  assert.equal((await fetch(BASE + "/status")).status, 401);
  assert.equal((await call("/status", null, { authorization: "Bearer nope" })).status, 401);
  assert.equal((await call("/status", null, { origin: "https://evil.example" })).status, 403);
  const r = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-H", "Host: evil.example", "-H", `Authorization: Bearer ${KEY}`, BASE + "/status"]);
  assert.equal(r.stdout.toString(), "421");
  const s = await (await call("/status")).json();
  assert.equal(s.model, "fake-model");
});

test("the stand-in passes chat to the owner's model and keeps the meter", async () => {
  const c = await (await call("/v1/chat/completions", { model: "anything", messages: [{ role: "user", content: "hi" }] })).json();
  assert.ok(c.choices[0].message.content.includes("fake-model"));
  await call("/v1/meter", { trims: 2, keptOut: 5000 });
  const s = await (await call("/status")).json();
  assert.equal(s.meter.today.trims, 2);
  assert.equal(s.meter.today.keptOut, 5000);
});

const hook = (sub, input, e = env) => spawnSync(process.execPath, [HELPER, "hook", sub], { env: { ...e, HOME: home }, input: JSON.stringify(input) });

test("hook trim: long Bash output is shortened with rules, errors kept, original fetchable; short output untouched", async () => {
  const big = Array.from({ length: 3000 }, (_, i) => `PASS test ${i}`).concat(["Error: boom at x.js:9"]).join("\n");
  const r = hook("trim", { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: big, stderr: "", interrupted: false, isImage: false } });
  assert.equal(r.status, 0);
  const u = JSON.parse(r.stdout.toString()).hookSpecificOutput.updatedToolOutput;
  assert.ok(u.stdout.includes("Error: boom at x.js:9"));
  assert.ok(u.stdout.length < big.length / 5);
  assert.equal(u.interrupted, false);
  const id = u.stdout.match(/id "(o_[^"]+)"/)[1];
  const got = await mcpCall([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fetch", arguments: { id, from: 3001, to: 3001 } } }]);
  assert.equal(got[0].result.content[0].text, "3001: Error: boom at x.js:9");
  const s = hook("trim", { tool_name: "Bash", tool_response: { stdout: "short", stderr: "" } });
  assert.equal(s.stdout.toString(), "");
});

test("hook trim: when Claude Code saved a long output to a file, the whole of it is trimmed (the failure at the end too)", () => {
  const whole = Array.from({ length: 1200 }, (_, i) => `tests/t.py::test_${i} PASSED`).concat(["tests/t.py::test_x FAILED", "E   AssertionError: expected 42, received 41"]).join("\n");
  const saved = join(home, "saved-output.txt");
  writeFileSync(saved, whole);
  const r = hook("trim", { tool_name: "Bash", tool_response: { stdout: whole.slice(0, 30000), stderr: "", interrupted: false, isImage: false, persistedOutputPath: saved, persistedOutputSize: whole.length } });
  const u = JSON.parse(r.stdout.toString()).hookSpecificOutput.updatedToolOutput;
  assert.ok(u.stdout.includes("E   AssertionError: expected 42, received 41"));
  assert.ok(u.stdout.includes("FAILED"));
  assert.equal(u.persistedOutputPath, undefined);
  assert.equal(u.interrupted, false);
});

test("hook trim works without MLX Node (rules run anywhere) and never fails the tool", () => {
  const big = Array.from({ length: 3000 }, (_, i) => `ok ${i}`).join("\n");
  const r = hook("trim", { tool_name: "Bash", tool_response: { stdout: big, stderr: "" } }, { ...env, MLX_NODE_URL: "http://127.0.0.1:1" });
  assert.equal(r.status, 0);
  assert.ok(JSON.parse(r.stdout.toString()).hookSpecificOutput.updatedToolOutput.stdout.length < big.length);
  const bad = spawnSync(process.execPath, [HELPER, "hook", "trim"], { env, input: "not json" });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout.toString(), "");
});

test("hook rewrite quietens npm install", () => {
  const r = hook("rewrite", { tool_name: "Bash", tool_input: { command: "npm install", description: "x" } });
  const u = JSON.parse(r.stdout.toString()).hookSpecificOutput.updatedInput;
  assert.equal(u.command, "npm install --no-audit --no-fund --loglevel=error");
  assert.equal(u.description, "x");
});

function mcpCall(msgs, e = env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HELPER, "mcp"], { env: { ...e, HOME: home } });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
      const lines = out.split("\n").filter(Boolean);
      if (lines.length >= msgs.filter((m) => m.id !== undefined).length) {
        p.kill();
        resolve(lines.map((l) => JSON.parse(l)));
      }
    });
    for (const m of msgs) p.stdin.write(JSON.stringify(m) + "\n");
  });
}

test("tool server: initialize, list, explore with the model and without it", async () => {
  const proj = mkdtempSync(join(tmpdir(), "proj-"));
  mkdirSync(join(proj, "src"));
  writeFileSync(join(proj, "src/retry.js"), "export function withRetry(fn, attempts = 3) {\n  // exponential backoff\n}\n");
  writeFileSync(join(proj, "src/other.js"), "export const x = 1;\n");
  const r = await mcpCall([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "explore", arguments: { question: "where is the retry backoff?", root: proj } } }
  ]);
  const byId = Object.fromEntries(r.map((m) => [m.id, m]));
  assert.equal(byId[1].result.serverInfo.name, "mlx-node");
  assert.deepEqual(byId[2].result.tools.map((t) => t.name), ["explore", "digest", "fetch", "map", "status"]);
  assert.ok(byId[3].result.content[0].text.startsWith("FAKE ANSWER"));
  assert.ok(byId[3].result.content[0].text.includes("src/retry.js:1"));
  // MLX Node not there: explore falls back to the best matching lines
  const off = await mcpCall([{ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "explore", arguments: { question: "where is the retry backoff?", root: proj } } }], { ...env, MLX_NODE_URL: "http://127.0.0.1:1" });
  assert.ok(off[0].result.content[0].text.startsWith("Best matches"));
  assert.ok(off[0].result.content[0].text.includes("src/retry.js:"));
});
