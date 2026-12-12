#!/usr/bin/env node
// Turns runs.csv into summary.md: per mode, pass rate and median frontier tokens and wall time; per task, the same.
// Medians, not means (one runaway run shouldn't move the result). The change is mlx vs alone on the same tasks.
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
const fmt = (n) => (Number.isNaN(n) ? "–" : Math.round(n).toLocaleString("en-US"));
const pct = (a, b) => (Number.isNaN(a) || Number.isNaN(b) || !b ? "–" : `${a < b ? "−" : "+"}${Math.abs(((a - b) / b) * 100).toFixed(1)}%`);
const modes = [...new Set(data.map((d) => d.mode))];
const tasks = [...new Set(data.map((d) => d.task))];
const of = (m, t) => data.filter((d) => d.mode === m && (!t || d.task === t));

let md = `# Measurement ${dir.split("/").pop()}\n\n`;
try {
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  md += `Model: ${meta.model} · ${meta.claude} · ${meta.runs} runs per task and mode · ${meta.tasks.length} tasks\n\n`;
} catch {}
md += `| Mode | Passed | Median context tokens | Median output tokens | Median wall time (s) |\n|---|---|---|---|---|\n`;
const med = {};
for (const m of modes) {
  const r = of(m);
  med[m] = { ctx: median(r.map((d) => num(d.context))), out: median(r.map((d) => num(d.output))), wall: median(r.map((d) => num(d.wall_s))), pass: r.filter((d) => d.pass === "1").length / r.length };
  md += `| ${m} | ${r.filter((d) => d.pass === "1").length}/${r.length} | ${fmt(med[m].ctx)} | ${fmt(med[m].out)} | ${fmt(med[m].wall)} |\n`;
}
if (med.alone && med.mlx) {
  md += `\n**MLX Node vs alone:** context tokens ${pct(med.mlx.ctx, med.alone.ctx)}, output tokens ${pct(med.mlx.out, med.alone.out)}, wall time ${pct(med.mlx.wall, med.alone.wall)}, pass rate ${(med.mlx.pass * 100).toFixed(0)}% vs ${(med.alone.pass * 100).toFixed(0)}%.\n`;
  md += `\nGate (plan §4): 25% fewer frontier tokens with the same pass rate. ${med.mlx.ctx <= med.alone.ctx * 0.75 && med.mlx.pass >= med.alone.pass ? "**Met.**" : "**Not met.**"}\n`;
}
md += `\n## By task (medians)\n\n| Task | ${modes.map((m) => `${m} passed · context`).join(" | ")} | change |\n|---|${modes.map(() => "---").join("|")}|---|\n`;
for (const t of tasks) {
  const cells = modes.map((m) => {
    const r = of(m, t);
    return `${r.filter((d) => d.pass === "1").length}/${r.length} · ${fmt(median(r.map((d) => num(d.context))))}`;
  });
  const c = med.alone && med.mlx ? pct(median(of("mlx", t).map((d) => num(d.context))), median(of("alone", t).map((d) => num(d.context)))) : "";
  md += `| ${t} | ${cells.join(" | ")} | ${c} |\n`;
}
md += `\nContext tokens = input + cache writes + cache reads, every model the agent used, from its own JSON output. Raw runs: runs.csv and one JSON per run.\n`;
writeFileSync(join(dir, "summary.md"), md);
process.stdout.write(md);
