import { test } from "node:test";
import assert from "node:assert/strict";
import { trimText, tokens } from "../claude-code/helper/trim-rules.mjs";

test("short output is never touched", () => {
  const r = trimText("hello\nworld");
  assert.equal(r.trimmed, false);
  assert.equal(r.text, "hello\nworld");
});

test("errors survive word for word, passes fold, progress goes", () => {
  const lines = [];
  for (let i = 0; i < 2000; i++) lines.push(`  ✓ test case number ${i} works (3ms)`);
  for (let i = 0; i < 300; i++) lines.push(`Downloading package-${i}  ${i % 100}%`);
  lines.push("  1) parser handles empty input:");
  lines.push("     AssertionError: expected '' to equal 'x'");
  lines.push("      at Context.<anonymous> (test/parser.test.js:42:10)");
  const raw = lines.join("\n");
  const r = trimText(raw);
  assert.equal(r.trimmed, true);
  assert.ok(r.text.includes("AssertionError: expected '' to equal 'x'"));
  assert.ok(r.text.includes("test/parser.test.js:42:10"));
  assert.ok(r.text.includes("2000 passing lines folded"));
  assert.ok(!r.text.includes("Downloading package-7 "));
  assert.ok(r.after < r.before / 10);
});

test("identical lines fold", () => {
  const raw = Array.from({ length: 3000 }, () => "warning: unused variable `x` in 12ms").join("\n");
  const r = trimText(raw);
  assert.equal(r.trimmed, true);
  assert.ok(r.text.split("\n").length < 5);
  assert.ok(/repeated 2999 more times/.test(r.text));
});

test("long output with no errors keeps head and tail", () => {
  const raw = Array.from({ length: 4000 }, (_, i) => `row ${i} value ${i * 7} something else here`).join("\n");
  const r = trimText(raw);
  assert.equal(r.trimmed, true);
  assert.ok(r.text.startsWith("row 0 "));
  assert.ok(r.text.includes("row 3999 "));
  assert.ok(r.text.includes("left out"));
  assert.ok(tokens(r.text) < 1000);
});

test("never returns something about as long as the original", () => {
  const raw = Array.from({ length: 900 }, (_, i) => `error ${i}: this line is an error and must stay`).join("\n");
  const r = trimText(raw);
  // every line is important: nothing to gain, so the original goes through
  assert.equal(r.trimmed, false);
  assert.equal(r.text, raw);
});
