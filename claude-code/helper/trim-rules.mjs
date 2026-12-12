// Rules that shorten a tool's output before a coding agent reads it (plan §3 part A, "rules first").
// Pure: no I/O, no model. Failures and errors are kept word for word; repeats fold; progress noise goes.
// The caller keeps the original behind an id, so nothing is ever lost.

/** Rough token count, the same way every time (≈ 4 characters a token). Labelled "estimated" wherever shown. */
export const tokens = (s) => Math.ceil(String(s ?? "").length / 4);

/** Outputs under this many (estimated) tokens are never touched. */
export const MIN_TOKENS = 2000;
/** What a trimmed result aims for. */
export const TARGET_TOKENS = 1200;

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g;
// a line that matters: an error, failure, warning, traceback or assertion, in the usual spellings
const IMPORTANT =
  /\b(error|errors|err!|fail|failed|failure|failures|fatal|panic|exception|traceback|assert|assertion|warning|warn|denied|refused|not found|cannot|can't|unable|undefined|segfault|abort|killed|timeout|timed out|expected|received|mismatch)\b|^\s*(E\s|FAIL|✗|✘|×|›)|^\s*at\s+\S+\s+\(|^\s*File ".*", line \d+/i;
// progress bars, spinners, download percentages and similar noise
const NOISE =
  /^\s*$|[█▓▒░■□▪▫]{3,}|\[[=#>\- ]{5,}\]|^\s*\d{1,3}(\.\d+)?%\s*(\||$)|^\s*(downloading|fetching|resolving|extracting|unpacking|progress)\b.*\d+%|^[\s⠁-⣿|\/\\-]{1,3}$|^\s*(npm|yarn|pnpm) (http|timing|sill|verb)\b/i;
// lines that say a check passed (folded into a count)
const PASSED = /^\s*(✓|✔|ok\b|PASS\b|passed\b|\.{3,}\s*ok$)|\bPASSED\b|\.\.\. ok$/;

/**
 * Shorten `text`. Returns { text, trimmed, before, after, kept } where kept = important lines kept verbatim.
 * opts: { min = MIN_TOKENS, target = TARGET_TOKENS, context = 2 }
 */
export function trimText(raw, opts = {}) {
  const min = opts.min ?? MIN_TOKENS;
  const target = opts.target ?? TARGET_TOKENS;
  const context = opts.context ?? 2;
  const text = String(raw ?? "");
  const before = tokens(text);
  if (before < min) return { text, trimmed: false, before, after: before, kept: 0 };

  // 1. strip colour codes and carriage-return redraws (keep the last state of a redrawn line)
  let lines = text
    .replace(ANSI, "")
    .split("\n")
    .map((l) => (l.includes("\r") ? l.split("\r").filter(Boolean).pop() ?? "" : l));

  // 2. drop noise, fold passed checks into one line, fold runs of identical lines
  const out = [];
  let passed = 0;
  let last = null;
  let repeat = 0;
  const flushRepeat = () => {
    if (repeat > 0) out.push(`  [the line above repeated ${repeat} more time${repeat === 1 ? "" : "s"}]`);
    repeat = 0;
  };
  for (const l of lines) {
    if (!IMPORTANT.test(l) && NOISE.test(l)) continue;
    if (!IMPORTANT.test(l) && PASSED.test(l)) {
      passed++;
      continue;
    }
    const norm = l.replace(/\d+(\.\d+)?(ms|s|m)\b/g, "#").trim();
    if (last !== null && norm === last) {
      repeat++;
      continue;
    }
    flushRepeat();
    out.push(l);
    last = norm;
  }
  flushRepeat();
  if (passed) out.unshift(`[${passed} passing line${passed === 1 ? "" : "s"} folded]`);
  lines = out;

  let result = lines.join("\n");
  if (tokens(result) <= target) return done(result);

  // 3. still long: keep every important line with a little context, the head and the tail
  const keep = new Set();
  const head = 15;
  const tail = 25;
  for (let i = 0; i < Math.min(head, lines.length); i++) keep.add(i);
  for (let i = Math.max(0, lines.length - tail); i < lines.length; i++) keep.add(i);
  let important = 0;
  lines.forEach((l, i) => {
    if (IMPORTANT.test(l)) {
      important++;
      for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep.add(j);
    }
  });
  const kept = [];
  let gap = 0;
  for (let i = 0; i < lines.length; i++) {
    if (keep.has(i)) {
      if (gap) kept.push(`  [… ${gap} line${gap === 1 ? "" : "s"} left out …]`);
      gap = 0;
      kept.push(lines[i]);
    } else gap++;
  }
  if (gap) kept.push(`  [… ${gap} line${gap === 1 ? "" : "s"} left out …]`);
  result = kept.join("\n");
  return done(result, important);

  function done(s, imp = lines.filter((l) => IMPORTANT.test(l)).length) {
    const after = tokens(s);
    // never return something longer, and never bother for a tiny saving
    if (after >= before * 0.9) return { text, trimmed: false, before, after: before, kept: 0 };
    return { text: s, trimmed: true, before, after, kept: imp };
  }
}

/** The note a trimmed result carries, so the agent knows it can ask for the original. */
export const trimNote = (id, before, after) =>
  `\n[MLX Node trimmed this output from about ${before.toLocaleString("en-US")} to ${after.toLocaleString("en-US")} tokens (estimated). Errors and failures are kept word for word. Full original: call the mlx-node fetch tool with id "${id}" (optionally a line range).]`;

/**
 * Shorten long search results ("path:line:text" per match, as Grep prints them): every file is kept, with its first
 * few matches and a count of the rest, so the agent still sees where everything is. Pure, like trimText.
 */
export function trimMatches(raw, opts = {}) {
  const min = opts.min ?? MIN_TOKENS;
  const target = opts.target ?? TARGET_TOKENS;
  const text = String(raw ?? "");
  const before = tokens(text);
  if (before < min) return { text, trimmed: false, before, after: before };
  const files = new Map();
  const order = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    const m = l.match(/^(.+?):(\d+)[:-]/) || l.match(/^([^:]+):/);
    const f = m ? m[1] : "";
    if (!files.has(f)) {
      files.set(f, []);
      order.push(f);
    }
    files.get(f).push(l);
  }
  const build = (per) => {
    const out = [];
    for (const f of order) {
      const ls = files.get(f);
      out.push(...ls.slice(0, per));
      if (ls.length > per) out.push(`  [… ${ls.length - per} more match${ls.length - per === 1 ? "" : "es"} in ${f || "this file"}]`);
    }
    return out.join("\n");
  };
  let s = build(3);
  if (tokens(s) > target) s = build(1);
  if (tokens(s) > target) s = order.map((f) => `${f}: ${files.get(f).length} match${files.get(f).length === 1 ? "" : "es"}`).join("\n");
  const after = tokens(s);
  if (after >= before * 0.9) return { text, trimmed: false, before, after: before };
  return { text: `[${order.length} file${order.length === 1 ? "" : "s"}, ${text.split("\n").filter(Boolean).length} matches]\n` + s, trimmed: true, before, after: tokens(s) };
}

/** Files whose whole content is output rather than source: only these are trimmed when the agent reads them. */
export const LOG_FILE = /\.(log|out|err|trace)(\.\d+)?$/i;
