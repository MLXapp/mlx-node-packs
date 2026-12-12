// The fixed tasks (plan §4). Eight bug fixes from SWE-bench Lite (MIT; github.com/princeton-nlp/SWE-bench), each
// decided by its hidden tests, and two questions about a code base, decided by the answer naming the right place.
// Environments follow SWE-bench's pins for each repository version.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fix = JSON.parse(readFileSync(join(here, "tasks-fix.json"), "utf8"));

const ENVS = {
  "sympy/sympy": { python: "3.9", pip: ["mpmath==1.3.0", "pytest"] },
  "pytest-dev/pytest@5.4": { python: "3.9", pip: ["py==1.11.0", "packaging==23.1", "attrs==23.1.0", "more-itertools==10.1.0", "pluggy==0.13.1", "iniconfig==2.0.0", "toml==0.10.2", "wcwidth", "xmlschema", "hypothesis", "mock", "nose", "requests"], pytestArgs: ["-p", "pytester"] },
  "pallets/flask@2.3": { python: "3.11", pip: ["click==8.1.3", "itsdangerous==2.1.2", "Jinja2==3.1.2", "MarkupSafe==2.1.1", "Werkzeug==2.3.7", "pytest==7.4.4"] }
};
const envFor = (t) => ENVS[`${t.repo}@${t.version}`] || ENVS[t.repo];
const testFiles = (patch) => [...new Set([...patch.matchAll(/^\+\+\+ b\/(\S+)$/gm)].map((m) => m[1]).filter((f) => f.endsWith(".py")))];

const byId = Object.fromEntries(fix.map((t) => [t.id, t]));
const base = (id) => ({ ...byId[id], env: envFor(byId[id]), testFiles: testFiles(byId[id].test_patch) });

// Measurement 2 (B-16): tasks where the product can act, beside the ten small ones above (the control group).
// - suite: the hidden test is in place and the prompt names the CI command, a verbose run of a whole test directory;
//   the failure sits among hundreds of passing lines.
// - log: the same, but the CI log is a file of several thousand lines in the repository root.
// - search: a question that needs a search across a large repository and cross-checking the hits.
// - long: two fixes in one session, each checked with a whole directory's tests (thirty turns or more).
const SUITE = (id, ci) => ({ ...base(id), id: `suite-${id}`, home: id, group: "long", preApply: true, ci });
const LONG_SYMPY = (() => {
  const a = base("sympy__sympy-21627");
  const b = base("sympy__sympy-21847");
  return {
    ...a,
    id: "long-sympy-21627-21847",
    home: "sympy__sympy-21627",
    group: "long",
    problem: `There are two issues to fix.\n\n## Issue 1\n\n${a.problem.trim()}\n\n## Issue 2\n\n${b.problem.trim()}`,
    test_patch: a.test_patch + b.test_patch,
    testFiles: [...a.testFiles, ...b.testFiles],
    fail_to_pass: [...a.fail_to_pass, ...b.fail_to_pass],
    pass_to_pass: [...a.pass_to_pass, ...b.pass_to_pass],
    goldOf: ["sympy__sympy-21627", "sympy__sympy-21847"],
    after: "When both are fixed, run the whole test directories of both areas (.venv/bin/python -m pytest -v sympy/functions/elementary/tests sympy/polys/tests) and make sure nothing else broke."
  };
})();
// the 27 classes outside tests that define both methods at this commit (found with Python's ast module)
const SERIES_CLASSES = ["Add", "Expr", "Function", "Derivative", "Subs", "Mul", "Pow", "exp", "log", "floor", "ceiling", "Piecewise", "sin", "cos", "tan", "cot", "ReciprocalTrigonometricFunction", "asin", "acos", "atan", "acot", "asec", "acsc", "besselj", "bessely", "gamma", "Integral"];

export const LONG_TASKS = [
  SUITE("sympy__sympy-21627", ".venv/bin/python -m pytest -v -p no:cacheprovider sympy/functions/elementary/tests"),
  SUITE("pytest-dev__pytest-7432", ".venv/bin/python -m pytest -v -p no:cacheprovider -p pytester testing/test_skipping.py testing/test_mark.py testing/test_runner.py testing/test_collection.py"),
  SUITE("pallets__flask-4992", ".venv/bin/python -m pytest -v -p no:cacheprovider tests/test_config.py tests/test_cli.py tests/test_json_tag.py"),
  {
    ...base("sympy__sympy-20442"),
    id: "log-sympy__sympy-20442",
    home: "sympy__sympy-20442",
    group: "long",
    preApply: true,
    log: { file: "ci.log", cmd: ".venv/bin/python -m pytest -v -p no:cacheprovider sympy/physics" }
  },
  {
    id: "search-sympy-series",
    kind: "qa",
    home: "qa-sympy-latex-matrix",
    group: "long",
    repo: "sympy/sympy",
    commit: fix.find((t) => t.id === "sympy__sympy-21614").commit,
    env: ENVS["sympy/sympy"],
    question:
      "In this repository, outside the tests, which classes define both a method named _eval_nseries and a method named _eval_as_leading_term? Answer with the class names only, one per line. Don't change any files.",
    // passes when at least 25 of the 27 are named (word match)
    expectNames: { names: SERIES_CLASSES, atLeast: 25 },
    expect: [{ file: "sympy/core/power.py", contains: "def _eval_as_leading_term" }]
  },
  LONG_SYMPY
];

export const TASKS = [
  ...fix.map((t) => ({ ...t, env: envFor(t), testFiles: testFiles(t.test_patch) })),
  {
    id: "qa-sympy-latex-matrix",
    kind: "qa",
    repo: "sympy/sympy",
    commit: fix.find((t) => t.id === "sympy__sympy-21614").commit,
    env: ENVS["sympy/sympy"],
    question:
      "In this repository, which file and which method of the LaTeX printer turn a matrix into LaTeX? Answer on one line as: <path> <method name>. Don't change any files.",
    expect: [
      { file: "sympy/printing/latex.py", contains: "def _print_MatrixBase", answer: "sympy/printing/latex.py" },
      { file: "sympy/printing/latex.py", contains: "def _print_MatrixBase", answer: "_print_MatrixBase" }
    ]
  },
  {
    id: "qa-pytest-keyword-option",
    kind: "qa",
    repo: "pytest-dev/pytest",
    commit: fix.find((t) => t.id === "pytest-dev__pytest-7432").commit,
    env: ENVS["pytest-dev/pytest@5.4"],
    question:
      "In this repository, in which file is the command-line option -k (select tests by keyword expression) registered? Answer on one line with the file path. Don't change any files.",
    expect: [{ file: "src/_pytest/mark/__init__.py", contains: '"-k"', answer: "src/_pytest/mark/__init__.py" }]
  },
  ...LONG_TASKS
];
