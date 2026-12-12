import { test } from "node:test";
import assert from "node:assert/strict";
import { rewrite } from "../claude-code/helper/rewrite-rules.mjs";

test("quietens a few noisy commands", () => {
  assert.equal(rewrite("npm install"), "npm install --no-audit --no-fund --loglevel=error");
  assert.equal(rewrite("pip install -e ."), "pip install -e . -q");
  assert.equal(rewrite("cargo test"), "cargo test -q");
});

test("leaves everything else alone", () => {
  for (const c of ["npm install --verbose", "pip install -q x", "npm test", "npm install && npm test", "npm install | tee log", "ls -la", "cargo test -v", "pip install $(cat reqs)", ""]) assert.equal(rewrite(c), null, c);
});
