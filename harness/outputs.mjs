#!/usr/bin/env node
// What the agent reads from eight real test runs, with and without the pack's rules (no model, no Mac, no plan usage).
//
//   node harness/outputs.mjs            set up the eight bug-fix tasks, apply each one's hidden tests (the state an agent
//                                       is in before its fix), run the tests the two ways an agent usually does, and put
//                                       the raw output, what the plugin's PostToolUse hook would hand the agent instead,
//                                       and the counts in harness/outputs/
//
// The rules are the plugin's own (claude-code/helper/trim-rules.mjs), applied exactly as its hook applies them
// (claude-code/helper/mlx.mjs hookTrim): stdout and stderr each on their own, only from 8,000 characters, and a trimmed
// field carries the note that says how to fetch the original. Tokens are estimated the pack's way (characters ÷ 4).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { TASKS } from "./tasks.mjs";
import { trimText, trimNote, tokens } from "../claude-code/helper/trim-rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WORK = process.env.MLX_HARNESS_HOME || join(homedir(), ".mlx-harness");
const OUT = join(here, "outputs");

// the hook's threshold, read from the hook itself so the two can't drift apart
const hookSrc = readFileSync(resolve(here, "../claude-code/helper/mlx.mjs"), "utf8");
const MIN_CHARS = Number((hookSrc.match(/const MIN_CHARS = (\d+)/) || [])[1]);
if (!MIN_CHARS) throw new Error("MIN_CHARS not found in claude-code/helper/mlx.mjs");

const sh = (cmd, cwd, opts = {}) => {
  const r = spawnSync("bash", ["-lc", cmd], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
  if (opts.check !== false && r.status !== 0) throw new Error(`failed (${r.status}): ${cmd}\n${(r.stderr || r.stdout).slice(-3000)}`);
  return r;
};
const log = (s) => process.stderr.write(s + "\n");

function prepare(task) {
  const dir = join(WORK, "tasks", task.id);
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dirname(dir), { recursive: true });
    sh(`git clone -q --filter=blob:none --no-checkout https://github.com/${task.repo}.git "${dir}"`, WORK);
    sh(`git -c advice.detachedHead=false checkout -q ${task.commit}`, dir);
  }
  sh(`git reset -q --hard ${task.commit} && git clean -q -fdx -e .venv -e _version.py -e "*.egg-info"`, dir);
  if (!existsSync(join(dir, ".venv", "bin", "python"))) {
    log(`  setting up ${task.id} (Python ${task.env.python})`);
    sh(`uv venv -q -p ${task.env.python} .venv`, dir);
    sh(`uv pip install -q -p .venv/bin/python ${task.env.pip.join(" ")}`, dir);
    sh(`uv pip install -q -p .venv/bin/python --no-deps -e .`, dir);
  }
  const patch = join(WORK, `test-${task.id}.patch`);
  writeFileSync(patch, task.test_patch);
  sh(`git apply --whitespace=nowarn "${patch}"`, dir);
  return dir;
}

/** What the hook hands the agent for one field (stdout or stderr). */
function hooked(text) {
  if (typeof text !== "string" || text.length < MIN_CHARS) return { text, trimmed: false };
  const t = trimText(text);
  if (!t.trimmed) return { text, trimmed: false };
  return { text: t.text + trimNote("<id>", t.before, t.after), trimmed: true };
}
const lines = (s) => (s ? s.split("\n").length - (s.endsWith("\n") ? 1 : 0) : 0);
const count = (s) => ({ lines: lines(s), chars: s.length, tokens: tokens(s) });

// the two ways an agent usually runs a task's tests (the harness prompt says ".venv/bin/python -m pytest")
const RUNS = [
  { id: "default", args: "" },
  { id: "verbose", args: "-v" }
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });
const rows = [];
for (const task of TASKS.filter((t) => t.kind === "fix")) {
  log(task.id);
  const dir = prepare(task);
  for (const run of RUNS) {
    const cmd = `.venv/bin/python -m pytest ${run.args} -p no:cacheprovider ${(task.env.pytestArgs || []).join(" ")} ${task.testFiles.join(" ")}`.replace(/\s+/g, " ").trim();
    const r = sh(cmd, dir, { check: false, timeout: 900_000, env: { ...process.env, COLUMNS: "120", PYTHONHASHSEED: "0" } });
    const raw = { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    const after = { stdout: hooked(raw.stdout), stderr: hooked(raw.stderr) };
    const rawAll = raw.stdout + raw.stderr;
    const afterAll = after.stdout.text + after.stderr.text;
    const base = join(OUT, task.id);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `${run.id}.cmd.txt`), cmd + "\n");
    writeFileSync(join(base, `${run.id}.raw.stdout.txt`), raw.stdout);
    writeFileSync(join(base, `${run.id}.raw.stderr.txt`), raw.stderr);
    writeFileSync(join(base, `${run.id}.agent.stdout.txt`), after.stdout.text);
    writeFileSync(join(base, `${run.id}.agent.stderr.txt`), after.stderr.text);
    rows.push({ task: task.id, run: run.id, command: cmd, exit: r.status, trimmed: after.stdout.trimmed || after.stderr.trimmed, before: count(rawAll), after: count(afterAll) });
    log(`  ${run.id}: ${count(rawAll).lines} → ${count(afterAll).lines} lines`);
  }
}

const sum = (k, f, set = rows) => set.reduce((a, r) => a + r[k][f], 0);
const long = rows.filter((r) => r.trimmed);
const total = { before: { lines: sum("before", "lines"), chars: sum("before", "chars"), tokens: sum("before", "tokens") }, after: { lines: sum("after", "lines"), chars: sum("after", "chars"), tokens: sum("after", "tokens") } };
const trimmedTotal = { runs: long.length, before: { lines: sum("before", "lines", long), chars: sum("before", "chars", long), tokens: sum("before", "tokens", long) }, after: { lines: sum("after", "lines", long), chars: sum("after", "chars", long), tokens: sum("after", "tokens", long) } };
const at = new Date().toISOString();
writeFileSync(join(OUT, "summary.json"), JSON.stringify({ at, minChars: MIN_CHARS, tokens: "estimated: characters ÷ 4, the pack's count", rows, total, trimmedTotal }, null, 1) + "\n");

const n = (x) => x.toLocaleString("en-US");
const pct = (a, b) => (a ? `${Math.round((1 - b / a) * 100)}%` : "–");
const md = [
  "# What the agent reads from eight real test runs",
  "",
  `Run ${at.slice(0, 16).replace("T", " ")} UTC with \`node harness/outputs.mjs\`. The eight bug-fix tasks of the harness (SWE-bench Lite, MIT), each with its hidden tests applied and no fix yet: the moment an agent runs the tests to see what fails. Each task's tests are run the two ways an agent usually runs them, \`python -m pytest <test files>\` and the same with \`-v\`.`,
  "",
  `**Before** is the test run's own output. **After** is what the plugin's PostToolUse hook hands the agent instead: the same rules (\`claude-code/helper/trim-rules.mjs\`) applied as the hook applies them, stdout and stderr each on their own, only from ${n(MIN_CHARS)} characters, with the note that says how to fetch the original. Nothing else is counted: no model, no Mac, no plan usage. Tokens are estimated as characters ÷ 4, the pack's own count.`,
  "",
  "| Task | Run | Lines before → after | Characters before → after | Est. tokens before → after | Trimmed |",
  "|---|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.task} | ${r.run} | ${n(r.before.lines)} → ${n(r.after.lines)} | ${n(r.before.chars)} → ${n(r.after.chars)} | ${n(r.before.tokens)} → ${n(r.after.tokens)} | ${r.trimmed ? "yes" : "no (under the threshold or no gain)"} |`),
  `| **All ${rows.length} runs** | | **${n(total.before.lines)} → ${n(total.after.lines)}** (−${pct(total.before.lines, total.after.lines)}) | **${n(total.before.chars)} → ${n(total.after.chars)}** (−${pct(total.before.chars, total.after.chars)}) | **${n(total.before.tokens)} → ${n(total.after.tokens)}** (−${pct(total.before.tokens, total.after.tokens)}) | ${rows.filter((r) => r.trimmed).length} of ${rows.length} |`,
  `| **The ${long.length} runs long enough to trim** | | **${n(trimmedTotal.before.lines)} → ${n(trimmedTotal.after.lines)}** (−${pct(trimmedTotal.before.lines, trimmedTotal.after.lines)}) | **${n(trimmedTotal.before.chars)} → ${n(trimmedTotal.after.chars)}** (−${pct(trimmedTotal.before.chars, trimmedTotal.after.chars)}) | **${n(trimmedTotal.before.tokens)} → ${n(trimmedTotal.after.tokens)}** (−${pct(trimmedTotal.before.tokens, trimmedTotal.after.tokens)}) | |`,
  "",
  "The rules leave short output alone: a run under 8,000 characters reaches the agent as it is. Every failure, error and assertion line stays word for word; what goes is passing tests (folded into one count), repeats and the middle of long tracebacks, and the agent can fetch the original at any time. One run per command; test timings and plugin lists vary a little from run to run.",
  "",
  "Every file is next to this one: `<task>/<run>.cmd.txt` (the command), `.raw.stdout.txt` / `.raw.stderr.txt` (before) and `.agent.stdout.txt` / `.agent.stderr.txt` (after). `summary.json` has the same numbers.",
  "",
  "What this is not: a measurement of a whole agent session or of a plan's usage. That is `harness/run.mjs` (ten tasks, with and without MLX Node, the agent's own token report)."
].join("\n");
writeFileSync(join(OUT, "README.md"), md + "\n");
console.log(md);
