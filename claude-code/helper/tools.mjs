// The helper tools (plan §3 part A): explore, digest, fetch, map, status. Deliberately few.
import { join } from "node:path";
import { search, around, walk, readText } from "./files.mjs";
import { trimText, tokens, trimNote } from "./trim-rules.mjs";
import { keep, original, count, meterView } from "./store.mjs";
import { ask, modelReady } from "./model.mjs";

const started = Date.now();
const str = { type: "string" };

export const TOOLS = [
  {
    name: "explore",
    description:
      "Answer a question about a project by reading its files on this Mac, with file:line references, so you don't have to read the files yourself. Use it for 'where is X handled', 'how does Y work', 'which files touch Z'. Pass the project's absolute root path.",
    inputSchema: { type: "object", properties: { question: str, root: { ...str, description: "absolute path of the project" }, glob: { ...str, description: "optional, e.g. src/**/*.ts" } }, required: ["question", "root"] }
  },
  {
    name: "digest",
    description:
      "Read a long file or a long piece of text (a log, test output) on this Mac and return only the part that matters, plus an id for the full original. Errors and failures are kept word for word. Give `focus` to say what you're looking for.",
    inputSchema: { type: "object", properties: { path: { ...str, description: "absolute path of a file" }, text: str, focus: str } }
  },
  {
    name: "fetch",
    description: "Return the full original behind an id from digest or a trimmed tool result, or a line range of it. Nothing is ever lost.",
    inputSchema: { type: "object", properties: { id: str, from: { type: "integer" }, to: { type: "integer" } }, required: ["id"] }
  },
  {
    name: "map",
    description:
      "Run one short instruction over many files on this Mac (label, extract, summarise) and get one line back per file. For bulk work you'd otherwise do file by file. Up to 50 files.",
    inputSchema: { type: "object", properties: { instruction: str, root: str, glob: str, limit: { type: "integer" } }, required: ["instruction", "root", "glob"] }
  },
  {
    name: "status",
    description: "MLX Node's model, uptime and today's counts (requests handled, tokens generated, tokens kept out of your context; estimated).",
    inputSchema: { type: "object", properties: {} }
  }
];

export async function callTool(name, a = {}) {
  count("requests");
  switch (name) {
    case "explore":
      return explore(a);
    case "digest":
      return digest(a);
    case "fetch":
      return fetchOriginal(a);
    case "map":
      return mapFiles(a);
    case "status":
      return JSON.stringify({ model: (await modelReady()) ?? null, uptimeS: Math.round((Date.now() - started) / 1000), meter: meterView() }, null, 1);
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

async function explore({ question, root, glob }) {
  const r = search(root, question, { glob, max: 40 });
  if (!r.hits.length) return `No lines in ${r.scanned} files matched ${r.keywords.join(", ") || "the question"}. Try other words or a glob.`;
  const list = r.hits.map((h) => `${h.rel}:${h.line}  ${h.text}`).join("\n");
  // what reading those files would have cost the agent, roughly: the distinct files touched
  const touched = [...new Set(r.hits.map((h) => h.rel))];
  let wouldRead = 0;
  for (const rel of touched.slice(0, 15)) wouldRead += tokens(readText(join(root, rel)) ?? "");
  if (!(await modelReady())) {
    const out = `Best matches for ${r.keywords.join(", ")} (${r.scanned} files scanned${r.truncated ? ", stopped at the limit" : ""}):\n${list}`;
    count("keptOut", Math.max(0, wouldRead - tokens(out)));
    return out;
  }
  const ctx = r.hits
    .slice(0, 14)
    .map((h) => `--- ${h.rel}:${h.line}\n${around(join(root, h.rel), h.line, 5)}`)
    .join("\n");
  const answer = await ask(
    "You answer questions about a code base from the excerpts given. Be short and exact. Cite file:line for every claim. If the excerpts don't answer it, say which files to read next.",
    `Question: ${question}\n\nExcerpts:\n${ctx}`,
    { maxTokens: 350 }
  );
  const out = `${answer}\n\nMatches:\n${r.hits.slice(0, 15).map((h) => `${h.rel}:${h.line}`).join("\n")}`;
  count("keptOut", Math.max(0, wouldRead - tokens(out)));
  return out;
}

async function digest({ path, text, focus }) {
  let src = text;
  if (path) {
    src = readText(path);
    if (src === null) throw new Error("not a text file");
  }
  if (!src) throw new Error("give path or text");
  const id = keep(src);
  const r = trimText(src, { min: 0 });
  let body = r.trimmed ? r.text : src;
  if (tokens(body) > 1500 && (await modelReady())) {
    body = await ask(
      "Shorten this tool output for a coding agent. Keep every error, failure, file:line and number exactly. Drop repetition and noise. Plain text.",
      `${focus ? `Looking for: ${focus}\n\n` : ""}${body.slice(0, 60_000)}`,
      { maxTokens: 600 }
    );
  }
  const before = tokens(src);
  const after = tokens(body);
  if (after < before) count("keptOut", before - after);
  return body + trimNote(id, before, after);
}

function fetchOriginal({ id, from, to }) {
  const t = original(id);
  if (t === null) return `No original with id ${id} (originals are kept 24 hours).`;
  if (!from && !to) return t;
  const lines = t.split("\n");
  const a = Math.max(1, from ?? 1);
  const b = Math.min(lines.length, to ?? lines.length);
  return lines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join("\n");
}

async function mapFiles({ instruction, root, glob, limit }) {
  if (!(await modelReady())) throw new Error("map needs MLX Node running with its model");
  const n = Math.max(1, Math.min(50, limit ?? 50));
  const { files } = walk(root, glob);
  const out = [];
  let read = 0;
  for (const f of files.slice(0, n)) {
    const t = readText(f.path);
    if (t === null) continue;
    read += tokens(t);
    const a = await ask("Follow the instruction for this one file. Answer in one line.", `Instruction: ${instruction}\n\nFile ${f.rel}:\n${t.slice(0, 40_000)}`, { maxTokens: 80 });
    out.push(`${f.rel}: ${a.replace(/\s+/g, " ")}`);
  }
  const res = out.join("\n") + (files.length > n ? `\n[${files.length - n} more files matched; raise limit or narrow the glob]` : "");
  count("keptOut", Math.max(0, read - tokens(res)));
  return res;
}
