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
  }
];
