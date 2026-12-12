#!/usr/bin/env node
// The measurement (plan §4): fixed tasks on public repositories, each decided by a test, run with the agent alone and
// with MLX Node attached. Records the frontier model's tokens (from the agent's own report), wall time, pass or fail,
// and, per run, which tools the agent called, how much of what it read came from tool results, how many times the
// plugin's hooks trimmed, and whether MLX Node's meter could be read. Nothing here guesses a saving.
//
//   node harness/run.mjs --check                  set up every task; each fails before and passes with the known fix
//   node harness/run.mjs --selfcheck              only the self-check (one short agent run with the plugin)
//   node harness/run.mjs --modes alone,mlx --runs 3 [--small-runs 1] [--pack <plugin folder>] [--group small|long] [--tasks id,id] [--model sonnet] [--bare]
//
// Before any agent run with the plugin, the self-check runs one command that prints well over 2,000 tokens through
// the plugin in exactly the set-up the runs use, and stops everything if the hook didn't trim it (--skip-selfcheck to
// override, never for a measurement). Needs git, uv, claude on PATH; for mlx, MLX Node (or the stand-in) running.
// Work goes to ~/.mlx-harness (repos, environments) and results/<stamp>/ next to this file.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { TASKS } from "./tasks.mjs";
import { nodeKey, NODE_URL } from "../claude-code/helper/node.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WORK = process.env.MLX_HARNESS_HOME || join(homedir(), ".mlx-harness");
const TRIM_MARK = "MLX Node trimmed this output";
const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith("--") ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true] : [])).filter((x) => x.length)
);
// --pack <folder>: measure another copy of the plugin (e.g. main's, checked out elsewhere)
const PACK = args.pack && args.pack !== true ? resolve(String(args.pack)) : resolve(here, "../claude-code");

const sh = (cmd, cwd, opts = {}) => {
  const r = spawnSync("bash", ["-lc", cmd], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
  if (opts.check !== false && r.status !== 0) throw new Error(`failed (${r.status}): ${cmd}\n${(r.stderr || r.stdout).slice(-3000)}`);
  return r;
};
const log = (s) => process.stderr.write(s + "\n");
const patchFiles = (patch) => [...new Set([...patch.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)].map((m) => m[1]))];

// ---------- setup: one clone per repository, one working copy and Python environment per task (tasks may share one)
function prepare(task) {
  const dir = join(WORK, "tasks", task.home || task.id);
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dirname(dir), { recursive: true });
    sh(`git clone -q --filter=blob:none --no-checkout https://github.com/${task.repo}.git "${dir}"`, WORK);
    sh(`git -c advice.detachedHead=false checkout -q ${task.commit}`, dir);
  }
  reset(task, dir);
  if (!existsSync(join(dir, ".venv", "bin", "python"))) {
    log(`  setting up ${task.home || task.id} (Python ${task.env.python})`);
    sh(`uv venv -q -p ${task.env.python} .venv`, dir);
    sh(`uv pip install -q -p .venv/bin/python ${task.env.pip.join(" ")}`, dir);
    sh(`uv pip install -q -p .venv/bin/python --no-deps -e .`, dir);
  }
  // suite and log tasks start from what CI sees: the new test is in place and failing
  if (task.preApply) applyTests(task, dir);
  if (task.log) {
    const cached = join(WORK, "logs", `${task.id}.log`);
    if (!existsSync(cached)) {
      log(`  writing the CI log for ${task.id} (one time)`);
      mkdirSync(dirname(cached), { recursive: true });
      sh(`${task.log.cmd} > "${cached}" 2>&1`, dir, { check: false, timeout: 1_800_000 });
    }
    copyFileSync(cached, join(dir, task.log.file));
  }
  return dir;
}

function reset(task, dir) {
  sh(`git reset -q --hard ${task.commit} && git clean -q -fdx -e .venv -e _version.py -e "*.egg-info"`, dir);
}

function applyTests(task, dir) {
  // put the test files back as they were at the commit (the agent is told not to change tests), then add the hidden tests
  for (const f of patchFiles(task.test_patch)) {
    const at = sh(`git cat-file -e ${task.commit}:${f}`, dir, { check: false }).status === 0;
    if (at) sh(`git checkout -q ${task.commit} -- "${f}"`, dir);
    else rmSync(join(dir, f), { force: true });
  }
  const patch = join(WORK, `test-${task.id}.patch`);
  writeFileSync(patch, task.test_patch);
  sh(`git apply --whitespace=nowarn "${patch}"`, dir);
}

// ---------- deciding: apply the hidden tests, run them, read JUnit XML
function decide(task, dir) {
  if (task.kind === "qa") return null; // decided from the answer
  applyTests(task, dir);
  const xml = join(dir, ".mlx-junit.xml");
  sh(`.venv/bin/python -m pytest -q -p no:cacheprovider -o addopts="" ${(task.env.pytestArgs || []).join(" ")} ${task.testFiles.join(" ")} --junitxml="${xml}"`, dir, { check: false, timeout: 900_000 });
  const res = existsSync(xml) ? junit(readFileSync(xml, "utf8")) : new Map();
  const ok = (id) => {
    const want = id.includes("::") ? id.split("::").slice(-1)[0] : id;
    const cls = id.includes("::") ? id.split("::").slice(-2, -1)[0] : null;
    // SWE-bench cuts parametrized ids at the first space ("test_x[not"): match those as a prefix
    const cut = want.includes("[") && !want.endsWith("]");
    const hits = [...res.entries()].filter(([k]) => (cut ? k.name.startsWith(want) : k.name === want) && (!cls || cls.endsWith(".py") || k.cls.endsWith(cls)));
    return hits.length > 0 && hits.every(([, v]) => v === "pass");
  };
  const f2p = task.fail_to_pass.filter(ok).length;
  const p2p = task.pass_to_pass.filter(ok).length;
  return { pass: f2p === task.fail_to_pass.length && p2p === task.pass_to_pass.length, f2p: `${f2p}/${task.fail_to_pass.length}`, p2p: `${p2p}/${task.pass_to_pass.length}` };
}

function junit(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (k) => (m[1].match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1] ?? "";
    const body = m[3] ?? "";
    const state = /<(failure|error)\b/.test(body) ? "fail" : /<skipped\b/.test(body) ? "skip" : "pass";
    out.set({ cls: attr("classname"), name: attr("name").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") }, state);
  }
  return out;
}

function verdictQa(task, answer) {
  const ans = String(answer ?? "");
  if (task.expectNames) {
    const named = task.expectNames.names.filter((n) => new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(ans)).length;
    return { pass: named >= task.expectNames.atLeast, f2p: `${named}/${task.expectNames.names.length}`, p2p: "" };
  }
  return { pass: task.expect.every((e) => ans.includes(e.answer)), f2p: "", p2p: "" };
}

// ---------- one agent run
function prompt(task) {
  if (task.kind === "qa") return task.question;
  const lines = [`You are working in a clone of ${task.repo}. Fix the issue below in the library code. A Python environment is ready at .venv (run tests with .venv/bin/python -m pytest).`];
  if (task.ci) lines.push(`Continuous integration runs \`${task.ci}\` and it fails. Run it, find what fails and fix the library code.`);
  if (task.log) lines.push(`Continuous integration failed; its full log is in ${task.log.file} at the repository root. Find what failed and fix the library code.`);
  lines.push(`Don't add or change tests. When the fix is done, reply with one line saying what you changed.`);
  if (task.after) lines.push(task.after);
  lines.push("", "Issue:", task.problem.trim());
  return lines.join("\n");
}

function runAgent(text, dir, mode, home) {
  const key = process.env.MLX_NODE_KEY || nodeKey();
  const env = { MLX_NODE_URL: NODE_URL, MLX_NODE_KEY: key, ...(home ? { MLX_NODE_HOME: home } : {}) };
  const mcp = mode === "mlx" ? { mcpServers: { "mlx-node": { type: "stdio", command: "node", args: [join(PACK, "helper", "mlx.mjs"), "mcp"], env } } } : { mcpServers: {} };
  const a = [
    "-p", text,
    "--output-format", "stream-json", "--verbose",
    "--no-session-persistence",
    "--permission-mode", "acceptEdits",
    "--allowedTools", "Bash", "Read", "Edit", "MultiEdit", "Write", "Grep", "Glob", "mcp__mlx-node",
    "--setting-sources", "project,local",
    "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp)
  ];
  if (args.model) a.push("--model", args.model);
  if (args.bare) a.push("--bare");
  if (mode === "mlx") a.push("--plugin-dir", PACK);
  const t0 = Date.now();
  const r = spawnSync("claude", a, { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: Number(args.timeout || 2400) * 1000, env: { ...process.env, ...env } });
  return { wall: Date.now() - t0, s: readStream(r.stdout || ""), stream: r.stdout || "", stderr: (r.stderr || "").slice(-2000), status: r.status };
}

/** What happened in one run, from the agent's stream: tools called, tool results (sizes, and how often each was
 * read again by a later request), requests, the first request's size (the agent's fixed part), and the final report. */
export function readStream(stdout) {
  const s = { init: null, result: null, calls: {}, requests: 0, firstCtx: null, toolTokens: 0, toolReread: 0, trimmedResults: 0, results: [] };
  const names = new Map();
  const seen = new Set();
  const ctx = (u) => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
  for (const line of stdout.split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === "system" && e.subtype === "init") s.init = { tools: e.tools ?? [], mcp: e.mcp_servers ?? [], plugins: e.plugins ?? [], model: e.model };
    else if (e.type === "result") s.result = e;
    else if (e.type === "assistant" && !e.parent_tool_use_id) {
      const m = e.message ?? {};
      if (m.id && !seen.has(m.id)) {
        seen.add(m.id);
        s.requests++;
        if (s.firstCtx === null) s.firstCtx = ctx(m.usage);
      }
      for (const b of m.content ?? []) if (b.type === "tool_use") {
        names.set(b.id, b.name);
        s.calls[b.name] = (s.calls[b.name] ?? 0) + 1;
      }
    } else if (e.type === "user" && !e.parent_tool_use_id) {
      for (const b of e.message?.content ?? []) if (b.type === "tool_result") {
        const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("");
        const tok = Math.ceil(text.length / 4);
        s.toolTokens += tok;
        const trimmed = text.includes(TRIM_MARK);
        if (trimmed) s.trimmedResults++;
        s.results.push({ tool: names.get(b.tool_use_id) ?? "?", tokens: tok, after: s.requests, trimmed });
      }
    }
  }
  // each tool result is sent again with every later request
  for (const r of s.results) s.toolReread += r.tokens * Math.max(0, s.requests - r.after);
  return s;
}

/** Frontier tokens from the agent's own report: every model it used, summed (subagents included). */
export function usageOf(j) {
  const u = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, costUsd: j?.total_cost_usd ?? null, turns: j?.num_turns ?? null };
  const mu = j?.modelUsage;
  if (mu && typeof mu === "object" && Object.keys(mu).length) {
    for (const m of Object.values(mu)) {
      u.input += m.inputTokens ?? 0;
      u.cacheWrite += m.cacheCreationInputTokens ?? 0;
      u.cacheRead += m.cacheReadInputTokens ?? 0;
      u.output += m.outputTokens ?? 0;
    }
  } else if (j?.usage) {
    u.input = j.usage.input_tokens ?? 0;
    u.cacheWrite = j.usage.cache_creation_input_tokens ?? 0;
    u.cacheRead = j.usage.cache_read_input_tokens ?? 0;
    u.output = j.usage.output_tokens ?? 0;
  }
  u.context = u.input + u.cacheWrite + u.cacheRead; // every token the frontier model read
  return u;
}

/** The helper's own counts for one run (a fresh MLX_NODE_HOME per run): hook trims, tokens kept out, tool calls. */
function helperCounts(home) {
  try {
    const m = JSON.parse(readFileSync(join(home, "meter.json"), "utf8"));
    const t = { trims: 0, keptOut: 0, requests: 0 };
    for (const d of Object.values(m)) for (const k of Object.keys(t)) t[k] += d[k] ?? 0;
    return t;
  } catch {
    return { trims: 0, keptOut: 0, requests: 0 };
  }
}

/** MLX Node's meter, or null when it can't be read (never 0 for "unreadable"). */
function meterNow() {
  const key = process.env.MLX_NODE_KEY || nodeKey();
  if (!key) return null;
  const r = sh(`curl -s -m 3 -H "Authorization: Bearer ${key}" ${NODE_URL}/status`, here, { check: false });
  try {
    const t = JSON.parse(r.stdout).meter.total;
    return typeof t?.requests === "number" ? t : null;
  } catch {
    return null;
  }
}

// ---------- the self-check: one command that prints well over 2,000 tokens, through the plugin, in the runs' set-up
function selfcheck(out) {
  const dir = join(out, "selfcheck");
  const home = join(dir, ".home");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(dir, "ci.py"),
    [
      "for i in range(1, 1201):",
      "    print(f'tests/test_module_{i // 40:02d}.py::test_case_{i:04d} PASSED' + ' ' * 8 + f'[{i * 100 // 1201:3d}%]')",
      "print('tests/test_module_30.py::test_case_1201 FAILED')",
      "print('E   AssertionError: expected 42, received 41')",
      "print('=== 1 failed, 1200 passed in 12.34s ===')"
    ].join("\n") + "\n"
  );
  writeFileSync(join(dir, "build.log"), Array.from({ length: 2500 }, (_, i) => `[${String(i).padStart(4, "0")}] cc -O2 -c src/unit_${i}.c -o build/unit_${i}.o`).join("\n") + "\nld: error: undefined symbol: _mlx_init\n");
  log("self-check: one long command and one long log through the plugin");
  const r = runAgent(
    "Do exactly two things. First run this command with the Bash tool, once: python3 ci.py\nThen read the file build.log with the Read tool, once.\nThen reply with two lines: the line from the command that starts with E, and the line from build.log that contains error.",
    dir,
    "mlx",
    home
  );
  writeFileSync(join(out, "selfcheck.jsonl"), r.stream);
  const h = helperCounts(home);
  const server = (r.s.init?.mcp ?? []).find((m) => m.name === "mlx-node");
  const tools = (r.s.init?.tools ?? []).filter((t) => t.startsWith("mcp__mlx-node__"));
  const check = {
    bash: (r.s.calls.Bash ?? 0) > 0,
    trimmedInStream: r.s.trimmedResults > 0,
    readCalled: (r.s.calls.Read ?? 0) > 0,
    trimmedResults: r.s.results.filter((x) => x.trimmed).map((x) => x.tool),
    hookTrims: h.trims,
    keptOut: h.keptOut,
    server: server?.status ?? "missing",
    tools: tools.length,
    meter: meterNow() ? "readable" : "unreadable",
    answer: String(r.s.result?.result ?? "").trim().slice(0, 120)
  };
  writeFileSync(join(out, "selfcheck.json"), JSON.stringify(check, null, 1));
  log(`  Bash called: ${check.bash} · Read called: ${check.readCalled} · trimmed results: ${check.trimmedResults.join(", ") || "none"} · hook trims: ${check.hookTrims} (~${check.keptOut} tokens kept out) · helper server: ${check.server}, ${check.tools} tools · MLX Node meter: ${check.meter}`);
  const ok = check.bash && check.trimmedResults.includes("Bash") && check.hookTrims > 0 && check.server === "connected";
  if (!ok) log("SELF-CHECK FAILED: the plugin did not act in this set-up. Nothing else runs. Details in selfcheck.json and selfcheck.jsonl.");
  return ok;
}

// ---------- main
let ids = args.tasks && args.tasks !== true ? String(args.tasks).split(",") : TASKS.map((t) => t.id);
if (args.group && args.group !== true) ids = ids.filter((id) => (TASKS.find((t) => t.id === id).group || "small") === args.group);
const tasks = TASKS.filter((t) => ids.includes(t.id));

if (args.prepare && args.prepare !== true) {
  // one task ready for a person to watch an agent work on it (harness/record.sh): its folder and its prompt
  const t = TASKS.find((x) => x.id === args.prepare);
  if (!t) throw new Error(`no task ${args.prepare}`);
  process.stdout.write(JSON.stringify({ dir: prepare(t), prompt: prompt(t) }));
  process.exit(0);
}

if (args.check) {
  // base: the hidden tests fail; gold: the known fix makes them pass
  const gold = JSON.parse(readFileSync(join(here, "gold.json"), "utf8"));
  let bad = 0;
  for (const t of tasks) {
    if (t.kind === "qa") {
      const dir = prepare(t);
      const missing = t.expect.filter((e) => !existsSync(join(dir, e.file)) || !readFileSync(join(dir, e.file), "utf8").includes(e.contains));
      log(`${t.id}: ${missing.length ? "EXPECTED ANSWER NOT IN REPO " + JSON.stringify(missing) : "ok (answer present at this commit)"}`);
      bad += missing.length ? 1 : 0;
      continue;
    }
    const dir = prepare(t);
    if (t.log) log(`  ${t.log.file}: ${readFileSync(join(dir, t.log.file), "utf8").split("\n").length.toLocaleString("en-US")} lines`);
    const base = decide(t, dir);
    reset(t, dir);
    for (const g of t.goldOf || [t.home || t.id]) {
      writeFileSync(join(WORK, `gold-${g}.patch`), gold[g]);
      sh(`git apply --whitespace=nowarn "${join(WORK, `gold-${g}.patch`)}"`, dir);
    }
    const fixed = decide(t, dir);
    reset(t, dir);
    const good = !base.pass && fixed.pass;
    bad += good ? 0 : 1;
    log(`${t.id}: before ${base.pass ? "PASS (bad)" : "fail"} (${base.f2p}, ${base.p2p}) · with the fix ${fixed.pass ? "pass" : "FAIL (bad)"} (${fixed.f2p}, ${fixed.p2p})`);
  }
  process.exit(bad ? 1 : 0);
}

const modes = String(args.modes || "alone,mlx").split(",");
const runs = Number(args.runs || 3);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(here, "results", stamp);
mkdirSync(out, { recursive: true });

if (args.selfcheck) process.exit(selfcheck(out) ? 0 : 2);
if (modes.includes("mlx") && !args["skip-selfcheck"] && !selfcheck(out)) process.exit(2);

const csv = join(out, "runs.csv");
const COLS = "task,group,mode,run,pass,f2p,p2p,wall_s,turns,requests,input,cache_write,cache_read,output,context,first_request,tool_result_tokens,tool_tokens_reread,cost_usd,tools,mlx_tool_calls,hook_trims,hook_kept_out,meter_read,mlx_requests,mlx_kept_out";
writeFileSync(csv, COLS + "\n");
const meta = { started: new Date().toISOString(), plugin: JSON.parse(readFileSync(join(PACK, ".claude-plugin", "plugin.json"), "utf8")).version, model: args.model || "default", bare: !!args.bare, runs, smallRuns: args["small-runs"] ? Number(args["small-runs"]) : runs, modes, tasks: ids, claude: sh("claude --version", here, { check: false }).stdout.trim(), selfcheck: existsSync(join(out, "selfcheck.json")) ? JSON.parse(readFileSync(join(out, "selfcheck.json"), "utf8")) : null };
writeFileSync(join(out, "meta.json"), JSON.stringify(meta, null, 1));

// the control group can run fewer times than the tasks where the product can act (--small-runs)
const smallRuns = args["small-runs"] && args["small-runs"] !== true ? Number(args["small-runs"]) : runs;
for (let r = 1; r <= runs; r++) {
  for (const t of tasks) {
    if ((t.group || "small") === "small" && r > smallRuns) continue;
    // alternate the order so neither mode always runs first (warm caches)
    const order = (r + tasks.indexOf(t)) % 2 ? modes : [...modes].reverse();
    for (const mode of order) {
      const dir = prepare(t);
      const home = mode === "mlx" ? join(out, "home", `${t.id}.${r}`) : null;
      if (home) mkdirSync(home, { recursive: true });
      const before = mode === "mlx" ? meterNow() : null;
      log(`run ${r}/${runs} · ${t.id} · ${mode}`);
      const res = runAgent(prompt(t), dir, mode, home);
      const j = res.s.result;
      const u = usageOf(j);
      const verdict = t.kind === "qa" ? verdictQa(t, j?.result) : decide(t, dir);
      const after = mode === "mlx" ? meterNow() : null;
      const h = home ? helperCounts(home) : null;
      const mlxCalls = Object.entries(res.s.calls).filter(([n]) => n.startsWith("mcp__mlx-node__")).reduce((a, [, c]) => a + c, 0);
      const tools = Object.entries(res.s.calls).map(([n, c]) => `${n.replace("mcp__mlx-node__", "mlx:")}:${c}`).join(";");
      const row = [
        t.id, t.group || "small", mode, r, verdict.pass ? 1 : 0, verdict.f2p, verdict.p2p, (res.wall / 1000).toFixed(1), u.turns ?? "", res.s.requests,
        u.input, u.cacheWrite, u.cacheRead, u.output, u.context, res.s.firstCtx ?? "", res.s.toolTokens, res.s.toolReread, u.costUsd ?? "", tools,
        mode === "mlx" ? mlxCalls : "", h ? h.trims : "", h ? h.keptOut : "",
        mode === "mlx" ? (before && after ? 1 : 0) : "", before && after ? after.requests - before.requests : "", before && after ? after.keptOut - before.keptOut : ""
      ];
      appendFileSync(csv, row.join(",") + "\n");
      writeFileSync(join(out, `${t.id}.${mode}.${r}.jsonl`), res.stream);
      writeFileSync(join(out, `${t.id}.${mode}.${r}.json`), JSON.stringify({ result: j, stderr: res.stderr, status: res.status, diff: sh("git diff", dir, { check: false }).stdout.slice(0, 200_000) }, null, 1));
      log(`  ${verdict.pass ? "pass" : "FAIL"} · ${u.context.toLocaleString("en-US")} tokens read · ${res.s.requests} requests · tools ${tools || "none"}${h ? ` · hook trims ${h.trims}` : ""}`);
      reset(t, dir);
    }
  }
}
spawnSync(process.execPath, [join(here, "summary.mjs"), out], { stdio: "inherit" });
