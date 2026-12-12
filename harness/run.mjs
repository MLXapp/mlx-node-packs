#!/usr/bin/env node
// The measurement (plan §4): fixed tasks on public repositories, each decided by a test, run with the agent alone and
// with MLX Node attached, three times each. Records the frontier model's tokens (from the agent's own JSON output),
// wall time and pass or fail. Nothing here guesses a saving: the summary only compares what was recorded.
//
//   node harness/run.mjs --check                 set up every task and confirm its test fails before and passes with the known fix
//   node harness/run.mjs --modes alone,mlx --runs 3 [--tasks id,id] [--model sonnet] [--bare]
//
// Needs: git, uv (Python environments), claude (Claude Code) on PATH; for --modes mlx, MLX Node (or the stand-in) running.
// Work goes to ~/.mlx-harness (repos, environments) and results/<stamp>/ next to this file.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { TASKS } from "./tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PACK = resolve(here, "../claude-code");
const WORK = process.env.MLX_HARNESS_HOME || join(homedir(), ".mlx-harness");
const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith("--") ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true] : [])).filter((x) => x.length)
);

const sh = (cmd, cwd, opts = {}) => {
  const r = spawnSync("bash", ["-lc", cmd], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
  if (opts.check !== false && r.status !== 0) throw new Error(`failed (${r.status}): ${cmd}\n${(r.stderr || r.stdout).slice(-3000)}`);
  return r;
};
const log = (s) => process.stderr.write(s + "\n");

// ---------- setup: one clone per repository, one working copy and Python environment per task
function prepare(task) {
  const dir = join(WORK, "tasks", task.id);
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dirname(dir), { recursive: true });
    sh(`git clone -q --filter=blob:none --no-checkout https://github.com/${task.repo}.git "${dir}"`, WORK);
    sh(`git -c advice.detachedHead=false checkout -q ${task.commit}`, dir);
  }
  reset(task, dir);
  if (!existsSync(join(dir, ".venv", "bin", "python"))) {
    log(`  setting up ${task.id} (Python ${task.env.python})`);
    sh(`uv venv -q -p ${task.env.python} .venv`, dir);
    sh(`uv pip install -q -p .venv/bin/python ${task.env.pip.join(" ")}`, dir);
    sh(`uv pip install -q -p .venv/bin/python --no-deps -e .`, dir);
  }
  return dir;
}

function reset(task, dir) {
  sh(`git reset -q --hard ${task.commit} && git clean -q -fdx -e .venv -e _version.py -e "*.egg-info"`, dir);
}

// ---------- deciding: apply the hidden tests, run them, read JUnit XML
function decide(task, dir) {
  if (task.kind === "qa") return null; // decided from the answer
  const patch = join(WORK, `test-${task.id}.patch`);
  writeFileSync(patch, task.test_patch);
  sh(`git apply --whitespace=nowarn "${patch}"`, dir);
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

// ---------- one agent run
function prompt(task) {
  if (task.kind === "qa") return task.question;
  return [
    `You are working in a clone of ${task.repo}. Fix the issue below in the library code. A Python environment is ready at .venv (run tests with .venv/bin/python -m pytest).`,
    `Don't add or change tests. When the fix is done, reply with one line saying what you changed.`,
    "",
    "Issue:",
    task.problem.trim()
  ].join("\n");
}

function runAgent(task, dir, mode) {
  const node = process.env.MLX_NODE_URL || "http://127.0.0.1:47821";
  const key = process.env.MLX_NODE_KEY || (existsSync(join(homedir(), ".mlx-node", "key")) ? readFileSync(join(homedir(), ".mlx-node", "key"), "utf8").trim() : "");
  const mcp = mode === "mlx" ? { mcpServers: { "mlx-node": { type: "stdio", command: "node", args: [join(PACK, "helper", "mlx.mjs"), "mcp"], env: { MLX_NODE_URL: node, MLX_NODE_KEY: key } } } } : { mcpServers: {} };
  const a = [
    "-p", prompt(task),
    "--output-format", "json",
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
  const r = spawnSync("claude", a, { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: Number(args.timeout || 1800) * 1000, env: { ...process.env, MLX_NODE_URL: node, MLX_NODE_KEY: key } });
  const wall = Date.now() - t0;
  let j = null;
  try {
    j = JSON.parse(r.stdout.trim().split("\n").pop());
  } catch {}
  return { wall, j, stderr: (r.stderr || "").slice(-2000), status: r.status };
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

// ---------- main
const ids = args.tasks && args.tasks !== true ? String(args.tasks).split(",") : TASKS.map((t) => t.id);
const tasks = TASKS.filter((t) => ids.includes(t.id));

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
    const base = decide(t, dir);
    reset(t, dir);
    writeFileSync(join(WORK, `gold-${t.id}.patch`), gold[t.id]);
    sh(`git apply --whitespace=nowarn "${join(WORK, `gold-${t.id}.patch`)}"`, dir);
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
const csv = join(out, "runs.csv");
writeFileSync(csv, "task,mode,run,pass,f2p,p2p,wall_s,turns,input,cache_write,cache_read,output,context,cost_usd,mlx_requests,mlx_kept_out\n");
const meta = { started: new Date().toISOString(), model: args.model || "default", bare: !!args.bare, runs, modes, tasks: ids, claude: sh("claude --version", here, { check: false }).stdout.trim() };
writeFileSync(join(out, "meta.json"), JSON.stringify(meta, null, 1));

for (let r = 1; r <= runs; r++) {
  for (const t of tasks) {
    // alternate the order so neither mode always runs first (warm caches)
    const order = (r + tasks.indexOf(t)) % 2 ? modes : [...modes].reverse();
    for (const mode of order) {
      const dir = prepare(t);
      const before = mode === "mlx" ? meterNow() : null;
      log(`run ${r}/${runs} · ${t.id} · ${mode}`);
      const res = runAgent(t, dir, mode);
      const u = usageOf(res.j);
      let verdict;
      if (t.kind === "qa") {
        const ans = String(res.j?.result ?? "");
        verdict = { pass: t.expect.every((e) => ans.includes(e.answer)), f2p: "", p2p: "" };
      } else verdict = decide(t, dir);
      const after = mode === "mlx" ? meterNow() : null;
      const dReq = before && after ? after.requests - before.requests : "";
      const dKept = before && after ? after.keptOut - before.keptOut : "";
      appendFileSync(csv, [t.id, mode, r, verdict.pass ? 1 : 0, verdict.f2p, verdict.p2p, (res.wall / 1000).toFixed(1), u.turns ?? "", u.input, u.cacheWrite, u.cacheRead, u.output, u.context, u.costUsd ?? "", dReq, dKept].join(",") + "\n");
      writeFileSync(join(out, `${t.id}.${mode}.${r}.json`), JSON.stringify({ result: res.j, stderr: res.stderr, status: res.status, diff: sh("git diff", dir, { check: false }).stdout.slice(0, 200_000) }, null, 1));
      reset(t, dir);
    }
  }
}
spawnSync(process.execPath, [join(here, "summary.mjs"), out], { stdio: "inherit" });

function meterNow() {
  const node = process.env.MLX_NODE_URL || "http://127.0.0.1:47821";
  const key = process.env.MLX_NODE_KEY || (existsSync(join(homedir(), ".mlx-node", "key")) ? readFileSync(join(homedir(), ".mlx-node", "key"), "utf8").trim() : "");
  const r = sh(`curl -s -m 3 -H "Authorization: Bearer ${key}" -H "Host: 127.0.0.1:${new URL(node).port}" ${node}/status`, here, { check: false });
  try {
    return JSON.parse(r.stdout).meter.total;
  } catch {
    return { requests: 0, keptOut: 0 };
  }
}
