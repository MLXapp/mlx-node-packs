// Bounded reading of a project: walk, glob, search. Never follows symlinks out, skips what agents never need.
import { readdirSync, readFileSync, lstatSync, statSync } from "node:fs";
import { join, relative, isAbsolute, resolve } from "node:path";

const SKIP = new Set([".git", "node_modules", ".next", "dist", "build", "out", ".venv", "venv", "__pycache__", ".tox", "target", ".build", "DerivedData", "coverage", ".cache", "vendor"]);
export const LIMITS = { files: 2000, bytes: 4_000_000, fileBytes: 400_000, ms: 6000 };

export function globRe(glob) {
  let s = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      s += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") s += "[^/]*";
    else if (c === "?") s += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      s += "(" + glob.slice(i + 1, end).split(",").map((x) => x.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|") + ")";
      i = end;
    } else s += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + s + "$");
}

/** Text files under root (relative paths), bounded by count, bytes and time. */
export function walk(root, glob) {
  if (!root || !isAbsolute(root)) throw new Error("root must be an absolute path to the project");
  const re = glob ? globRe(glob) : null;
  const start = Date.now();
  const files = [];
  let bytes = 0;
  let truncated = false;
  const stack = [resolve(root)];
  while (stack.length) {
    if (files.length >= LIMITS.files || bytes >= LIMITS.bytes || Date.now() - start > LIMITS.ms) {
      truncated = true;
      break;
    }
    const dir = stack.pop();
    let ents;
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) stack.push(p);
        continue;
      }
      if (!e.isFile()) continue;
      const rel = relative(root, p);
      if (re && !re.test(rel)) continue;
      let size;
      try {
        size = lstatSync(p).size;
      } catch {
        continue;
      }
      if (size > LIMITS.fileBytes) continue;
      files.push({ rel, path: p, size });
      bytes += size;
    }
  }
  return { files, truncated };
}

export function readText(path) {
  const buf = readFileSync(path);
  if (buf.subarray(0, 8000).includes(0)) return null; // binary
  return buf.toString("utf8");
}

const STOP = new Set("the and for with that this from what where which when how does into are was were will would should could have has had not you your our its use used using about there their them then than also only just some such each other more most many make made file files code function functions class method methods".split(" "));

/** Words worth searching for in a question: identifiers and longer words. */
export function keywords(q) {
  const words = String(q).match(/[A-Za-z_][A-Za-z0-9_.$-]{2,}/g) ?? [];
  const out = [];
  for (const w of words) {
    const lw = w.toLowerCase().replace(/[.-]+$/, "");
    if (lw.length < 3 || STOP.has(lw)) continue;
    if (!out.includes(lw)) out.push(lw);
  }
  return out.slice(0, 12);
}

/** Lines that match the keywords, best first: [{rel, line, text, score}]. */
export function search(root, q, { glob, max = 40 } = {}) {
  const kws = keywords(q);
  const { files, truncated } = walk(root, glob);
  const hits = [];
  for (const f of files) {
    const t = readText(f.path);
    if (t === null) continue;
    const relLow = f.rel.toLowerCase();
    const pathBonus = kws.filter((k) => relLow.includes(k)).length;
    const lines = t.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].toLowerCase();
      let s = 0;
      for (const k of kws) if (low.includes(k)) s += k.length > 6 ? 2 : 1;
      if (!s) continue;
      if (/^\s*(export\s+)?(async\s+)?(def|class|function|fn|func|interface|type|struct|enum|const|let|var|public|private|static)\b/.test(lines[i])) s += 1;
      hits.push({ rel: f.rel, line: i + 1, text: lines[i].trim().slice(0, 200), score: s + pathBonus * 0.5 });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel) || a.line - b.line);
  return { keywords: kws, hits: hits.slice(0, max), scanned: files.length, truncated };
}

export function around(path, line, n = 4) {
  const t = readText(path);
  if (t === null) return "";
  const lines = t.split("\n");
  const a = Math.max(0, line - 1 - n);
  const b = Math.min(lines.length, line + n);
  return lines
    .slice(a, b)
    .map((l, i) => `${a + i + 1}: ${l}`)
    .join("\n");
}
