#!/usr/bin/env node
// mlx: the helper inside the pack (master plan §0). It runs as the agent's own subprocess, with the agent's access to
// the project, and is both the tool server and the hook handler:
//   mlx mcp            tool server over stdio (explore, digest, fetch, map, status)
//   mlx hook trim      PostToolUse: shorten long command output with rules (no model needed), original kept for fetch
//   mlx hook rewrite   PreToolUse: add a quieter flag to a few noisy commands
//   mlx status         one line: is MLX Node there, which model, today's counts
// Rules work anywhere; the Mac's model (through MLX Node's local port) is what MLX Node adds. Everything fails open.
import { readFileSync } from "node:fs";
import { trimText, trimMatches, trimNote, tokens, LOG_FILE } from "./trim-rules.mjs";
import { rewrite } from "./rewrite-rules.mjs";
import { keep, count, takePending, meterView } from "./store.mjs";
import { TOOLS, callTool } from "./tools.mjs";
import { modelReady } from "./model.mjs";
import { node } from "./node.mjs";

const VERSION = "0.1.2";
const MIN_CHARS = 8000; // ≈ 2,000 tokens: never trim below this

async function readStdin() {
  const parts = [];
  for await (const c of process.stdin) parts.push(c);
  return Buffer.concat(parts).toString("utf8");
}

async function flushMeter(ms = 300) {
  const p = takePending();
  if (Object.keys(p).length) await node("/v1/meter", { body: p, ms });
}

// ---------- hooks
async function hookTrim() {
  if (process.env.MLX_NODE_TRIM === "0") return;
  const input = JSON.parse((await readStdin()) || "{}");
  const r = input.tool_response;
  if (!r || typeof r !== "object" || r.isImage) return;
  const tool = input.tool_name || "Bash";
  let out = null;
  // kept out = what this result would have put in front of the agent without the hook, less what it does now;
  // never more (a whole file or a saved output the agent wasn't shown doesn't count), never below zero
  const shorten = (text, how = trimText, shown = text) => {
    if (typeof text !== "string" || text.length < MIN_CHARS) return null;
    const t = how(text);
    if (!t.trimmed) return null;
    const id = keep(text);
    const note = trimNote(id, t.before, t.after);
    count("trims");
    count("keptOut", Math.max(0, tokens(shown) - tokens(t.text + note)));
    return { text: t.text, note };
  };
  if (tool === "Bash") {
    // Claude Code keeps only the start of a long output in stdout and saves the whole of it to a file: trim the whole
    // of it, or the failures at the end would never be seen (and the note would wrongly say they were kept)
    let full = null;
    if (typeof r.persistedOutputPath === "string") {
      try {
        const saved = readFileSync(r.persistedOutputPath, "utf8");
        if (saved.length > String(r.stdout ?? "").length) full = saved;
      } catch {}
    }
    if (full !== null) {
      // Claude Code shows the agent about the first 2,000 characters of a saved output and the file's path
      const t = shorten(full, trimText, String(r.stdout ?? "").slice(0, 2000));
      if (t) {
        out = { ...r, stdout: t.text + t.note, stderr: "" };
        delete out.persistedOutputPath;
        delete out.persistedOutputSize;
      }
    } else {
      for (const field of ["stdout", "stderr"]) {
        const t = shorten(r[field]);
        if (t) (out ??= { ...r })[field] = t.text + t.note;
      }
    }
  } else if (tool === "Read") {
    // only logs and other output files: source code reaches the agent exactly as it is (it edits by exact text)
    const f = r.file;
    const path = String(f?.filePath ?? input.tool_input?.file_path ?? "");
    if (f && typeof f.content === "string" && LOG_FILE.test(path)) {
      // a whole-file read that Claude Code cut short (its own token cap): trim the whole file, so a failure near the
      // end is seen; a read with an offset or a limit is trimmed as it came
      let text = f.content;
      const ask = input.tool_input ?? {};
      if (ask.offset == null && ask.limit == null) {
        try {
          const whole = readFileSync(path, "utf8");
          if (whole.length > text.length) text = whole;
        } catch {}
      }
      const t = shorten(text, trimText, f.content);
      if (t) {
        const content = t.text + t.note + "\n[Line numbers in this trimmed view are not the file's. For exact lines, Read with an offset or fetch a line range.]";
        out = { ...r, file: { ...f, content, numLines: content.split("\n").length } };
        delete out.file.truncatedByTokenCap;
      }
    }
  } else if (tool === "Grep") {
    if (typeof r.content === "string") {
      const t = shorten(r.content, trimMatches);
      if (t) out = { ...r, content: t.text + t.note };
    }
  }
  if (!out) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: out } }));
  await flushMeter();
}

async function hookRewrite() {
  if (process.env.MLX_NODE_REWRITE === "0") return;
  const input = JSON.parse((await readStdin()) || "{}");
  const next = rewrite(input.tool_input?.command);
  if (!next) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...input.tool_input, command: next } } }));
}

// ---------- tool server (MCP over stdio: one JSON-RPC message per line)
function mcp() {
  let buf = "";
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  const handle = async (msg) => {
    const { id, method, params } = msg;
    if (method === "initialize")
      return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mlx-node", version: VERSION } } });
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      try {
        const text = await callTool(params?.name, params?.arguments ?? {});
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      } catch (e) {
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(e?.message || e) }], isError: true } });
      }
      flushMeter(500);
      return;
    }
    if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${method}` } });
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
        continue;
      }
      handle(msg);
    }
  });
}

// ---------- main: anything that goes wrong in a hook means say nothing, so the original goes through
const [cmd, sub] = process.argv.slice(2);
const quiet = (p) => p.catch(() => {}).finally(() => process.exit(0));
if (cmd === "mcp") mcp();
else if (cmd === "hook" && sub === "trim") quiet(hookTrim());
else if (cmd === "hook" && sub === "rewrite") quiet(hookRewrite());
else if (cmd === "status")
  quiet(
    (async () => {
      const m = await modelReady();
      const t = meterView().today;
      console.log(`mlx ${VERSION} · MLX Node: ${m ? `running, model ${m}` : "not answering (rules only)"} · today: ${t.trims} trims, ~${t.keptOut.toLocaleString("en-US")} tokens kept out (estimated)`);
    })()
  );
else {
  console.log("usage: mlx mcp | mlx hook trim | mlx hook rewrite | mlx status");
  process.exit(cmd ? 1 : 0);
}
