#!/usr/bin/env node
// Turns runs.csv into summary.md. Per group of tasks (small = the ten of measurement 1, the control group; long = tasks
// where the product can act) and mode: pass rate, and medians of every token the frontier model read, of what tool
// results put in front of it (once, and counted again on every later request), of its fixed part (the first request,
// before any file is opened), requests and cost; then what MLX Node did: helper tool calls, hook trims, and whether its
// meter could be read. Medians, not means (one runaway run shouldn't move the result). Nothing here guesses a saving.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const [head, ...rows] = readFileSync(join(dir, "runs.csv"), "utf8").trim().split("\n");
const keys = head.split(",");
const data = rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [keys[i], v])));
const num = (x) => (x === "" || x === undefined ? NaN : Number(x));
const median = (xs) => {
  const s = xs.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sum = (xs) => xs.filter((x) => !Number.isNaN(x)).reduce((a, b) => a + b, 0);
const fmt = (n, d = 0) => (Number.isNaN(n) ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (a, b) => (Number.isNaN(a) || Number.isNaN(b) || !b ? "–" : `${a < b ? "−" : "+"}${Math.abs(((a - b) / b) * 100).toFixed(1)}%`);
const modes = [...new Set(data.map((d) => d.mode))];
const groups = [...new Set(data.map((d) => d.group || "small"))];
const of = (m, g, t) => data.filter((d) => d.mode === m && (d.group || "small") === g && (!t || d.task === t));
const col = (r, k) => r.map((d) => num(d[k]));

let md = `# Measurement ${dir.split("/").pop()}\n\n`;
try {
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  md += `Plugin ${meta.plugin ?? "?"} · model: ${meta.model} · ${meta.claude} · ${meta.runs} runs per task and mode · ${meta.tasks.length} tasks\n\n`;
  if (meta.selfcheck) md += `Self-check before the runs: Bash ${meta.selfcheck.bash ? "called" : "NOT called"}, trimmed results: ${(meta.selfcheck.trimmedResults || []).join(", ") || "none"}, hook trims ${meta.selfcheck.hookTrims}, helper server ${meta.selfcheck.server} (${meta.selfcheck.tools} tools), MLX Node meter ${meta.selfcheck.meter}.\n\n`;
} catch {}

for (const g of groups) {
  md += `## ${g === "small" ? "Small tasks (control group)" : "Tasks where the product can act"}\n\n`;
  md += `| Mode | Passed | Tokens read (median) | From tool results, once | Tool results counting re-reads | First request (fixed part) | Requests | Cost, all runs |\n|---|---|---|---|---|---|---|---|\n`;
  const med = {};
  for (const m of modes) {
    const r = of(m, g);
    if (!r.length) continue;
    med[m] = { ctx: median(col(r, "context")), pass: r.filter((d) => d.pass === "1").length / r.length };
    md += `| ${m} | ${r.filter((d) => d.pass === "1").length}/${r.length} | ${fmt(med[m].ctx)} | ${fmt(median(col(r, "tool_result_tokens")))} | ${fmt(median(col(r, "tool_tokens_reread")))} | ${fmt(median(col(r, "first_request")))} | ${fmt(median(col(r, "requests")))} | $${fmt(sum(col(r, "cost_usd")), 2)} |\n`;
  }
  if (med.alone && med.mlx) {
    md += `\n**MLX Node vs alone:** tokens read ${pct(med.mlx.ctx, med.alone.ctx)}, pass rate ${(med.mlx.pass * 100).toFixed(0)}% vs ${(med.alone.pass * 100).toFixed(0)}%. `;
    md += `Gate (plan §4): 25% fewer with the same pass rate: ${med.mlx.ctx <= med.alone.ctx * 0.75 && med.mlx.pass >= med.alone.pass ? "**met**" : "**not met**"}.\n`;
  }
  const mr = of("mlx", g);
  if (mr.length) {
    const read = mr.filter((d) => d.meter_read === "1").length;
    md += `\nWith MLX Node (${mr.length} runs): helper tool calls ${fmt(sum(col(mr, "mlx_tool_calls")))} (in ${mr.filter((d) => num(d.mlx_tool_calls) > 0).length} runs), hook trims ${fmt(sum(col(mr, "hook_trims")))} (in ${mr.filter((d) => num(d.hook_trims) > 0).length} runs), ~${fmt(sum(col(mr, "hook_kept_out")))} tokens kept out by the helper's own estimate, MLX Node meter read in ${read} of ${mr.length} runs.\n`;
  }
  md += `\n| Task | ${modes.map((m) => `${m}: passed · tokens read · tools`).join(" | ")} | change |\n|---|${modes.map(() => "---").join("|")}|---|\n`;
  for (const t of [...new Set(data.filter((d) => (d.group || "small") === g).map((d) => d.task))]) {
    const cells = modes.map((m) => {
      const r = of(m, g, t);
      const tools = {};
      for (const d of r) for (const p of (d.tools || "").split(";").filter(Boolean)) {
        const [n, c] = [p.slice(0, p.lastIndexOf(":")), Number(p.slice(p.lastIndexOf(":") + 1))];
        tools[n] = (tools[n] || 0) + c;
      }
      return `${r.filter((d) => d.pass === "1").length}/${r.length} · ${fmt(median(col(r, "context")))} · ${Object.entries(tools).map(([n, c]) => `${n} ${c}`).join(", ") || "–"}`;
    });
    const c = pct(median(col(of("mlx", g, t), "context")), median(col(of("alone", g, t), "context")));
    md += `| ${t} | ${cells.join(" | ")} | ${c} |\n`;
  }
  md += "\n";
}
md += `Tokens read = input + cache writes + cache reads, every model the agent used, from its own report. Tool results are estimated (characters ÷ 4) from the agent's stream; "counting re-reads" adds each result once more for every later request in the run, since the whole conversation is sent again each time. First request = the size of the first request, before the agent has read anything. Raw runs: runs.csv, one JSON and one stream (.jsonl) per run.\n`;
writeFileSync(join(dir, "summary.md"), md);
process.stdout.write(md);
