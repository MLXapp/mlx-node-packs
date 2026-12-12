# What the agent reads from eight real test runs

Run 2026-12-12 09:56 UTC with `node harness/outputs.mjs`. The eight bug-fix tasks of the harness (SWE-bench Lite, MIT), each with its hidden tests applied and no fix yet: the moment an agent runs the tests to see what fails. Each task's tests are run the two ways an agent usually runs them, `python -m pytest <test files>` and the same with `-v`.

**Before** is the test run's own output. **After** is what the plugin's PostToolUse hook hands the agent instead: the same rules (`claude-code/helper/trim-rules.mjs`) applied as the hook applies them, stdout and stderr each on their own, only from 8,000 characters, with the note that says how to fetch the original. Nothing else is counted: no model, no Mac, no plan usage. Tokens are estimated as characters ÷ 4, the pack's own count.

| Task | Run | Lines before → after | Characters before → after | Est. tokens before → after | Trimmed |
|---|---|---|---|---|---|
| sympy__sympy-21614 | default | 34 → 34 | 1,994 → 1,994 | 499 → 499 | no (under the threshold or no gain) |
| sympy__sympy-21614 | verbose | 41 → 41 | 2,913 → 2,913 | 729 → 729 | no (under the threshold or no gain) |
| sympy__sympy-21847 | default | 126 → 126 | 6,365 → 6,365 | 1,592 → 1,592 | no (under the threshold or no gain) |
| sympy__sympy-21847 | verbose | 134 → 134 | 7,789 → 7,789 | 1,948 → 1,948 | no (under the threshold or no gain) |
| sympy__sympy-20154 | default | 57 → 57 | 3,144 → 3,144 | 786 → 786 | no (under the threshold or no gain) |
| sympy__sympy-20154 | verbose | 110 → 61 | 8,564 → 3,858 | 2,141 → 965 | yes |
| sympy__sympy-20442 | default | 57 → 57 | 2,918 → 2,918 | 730 → 730 | no (under the threshold or no gain) |
| sympy__sympy-20442 | verbose | 83 → 83 | 6,117 → 6,117 | 1,530 → 1,530 | no (under the threshold or no gain) |
| sympy__sympy-21627 | default | 157 → 157 | 6,646 → 6,646 | 1,662 → 1,662 | no (under the threshold or no gain) |
| sympy__sympy-21627 | verbose | 187 → 135 | 10,325 → 6,890 | 2,582 → 1,723 | yes |
| pytest-dev__pytest-7432 | default | 67 → 67 | 4,207 → 4,207 | 1,052 → 1,052 | no (under the threshold or no gain) |
| pytest-dev__pytest-7432 | verbose | 146 → 65 | 13,680 → 4,785 | 3,420 → 1,197 | yes |
| pytest-dev__pytest-7373 | default | 66 → 66 | 3,579 → 3,579 | 895 → 895 | no (under the threshold or no gain) |
| pytest-dev__pytest-7373 | verbose | 161 → 67 | 14,817 → 4,937 | 3,705 → 1,235 | yes |
| pallets__flask-4992 | default | 24 → 24 | 1,475 → 1,475 | 369 → 369 | no (under the threshold or no gain) |
| pallets__flask-4992 | verbose | 42 → 42 | 3,635 → 3,635 | 909 → 909 | no (under the threshold or no gain) |
| **All 16 runs** | | **1,492 → 1,216** (−18%) | **98,168 → 71,252** (−27%) | **24,549 → 17,821** (−27%) | 4 of 16 |
| **The 4 runs long enough to trim** | | **604 → 328** (−46%) | **47,386 → 20,470** (−57%) | **11,848 → 5,120** (−57%) | |

The rules leave short output alone: a run under 8,000 characters reaches the agent as it is. Every failure, error and assertion line stays word for word; what goes is passing tests (folded into one count), repeats and the middle of long tracebacks, and the agent can fetch the original at any time. One run per command; test timings and plugin lists vary a little from run to run.

Every file is next to this one: `<task>/<run>.cmd.txt` (the command), `.raw.stdout.txt` / `.raw.stderr.txt` (before) and `.agent.stdout.txt` / `.agent.stderr.txt` (after). `summary.json` has the same numbers.

What this is not: a measurement of a whole agent session or of a plan's usage. That is `harness/run.mjs` (ten tasks, with and without MLX Node, the agent's own token report).
