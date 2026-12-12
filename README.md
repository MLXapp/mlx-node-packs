# MLX Node packs

The small set of files that connects a coding agent to [MLX Node](https://mlx.app) on your Mac. MLX Node runs an open model on the Mac; the pack lets your agent hand it the reading, searching and trimming, so the model you pay for sees less.

MLX is never your agent's model. The pack uses the agent maker's documented hooks and tool connections; it doesn't touch your account or your subscription.

## What's here

| Folder | What |
|---|---|
| `claude-code/` | The plugin `mlx-node`: the helper `mlx` (tool server and hook handler, `helper/`), the hooks that trim long command output and quieten a few noisy commands, and a skill that says when to use the tools |
| `standin/` | A stand-in for MLX Node 0.20's local port (the Mac's model, the trim service, the meter), so the pack and the measurement run before the app ships |
| `harness/` | The measurement: fixed tasks on public repositories, each decided by a test, run with the agent alone and with MLX Node attached |
| `test/` | Tests for all of the above (`node --test test/*.test.mjs`) |

## Rules every pack follows

- **Fails open.** If MLX Node isn't running or doesn't answer in time, the original output goes through untouched.
- **Never touches edits or writes**, and never trims output under about 2,000 tokens.
- **Nothing is lost.** Every trimmed result says it was trimmed and gives the id of the full original, which the `fetch` tool returns (kept on the Mac for 24 hours).
- **Local only.** Nothing a pack handles leaves the Mac.

## How it works

The helper runs as your agent's own subprocess, with the agent's own access to your project. It trims with rules on its own, so that part works even when MLX Node isn't running. For `explore`, `digest` and `map` it asks MLX Node's local port (`127.0.0.1:47821`) for the Mac's model. MLX Node itself never reads your project.

Needs Node.js 18 or later on PATH (for now; a signed single-file helper is planned).

## Install (Claude Code)

```
claude plugin marketplace add MLXapp/mlx-node-packs
claude plugin install mlx-node@mlx
```

MLX Node must be running. The pack finds its key on its own (`MLX_NODE_KEY`, `~/.mlx-node/key`, or the file MLX Node writes in its own folder).

## The tools

| Tool | What it does |
|---|---|
| `explore` | Answers a question about the project from its files, with `file:line` references |
| `digest` | Returns the part of a long file or log that matters, plus an id for the original |
| `fetch` | Returns the full original for an id, or a line range of it |
| `map` | One instruction over many files, one line back per file |
| `status` | Model, uptime and today's counts |

## Run the stand-in

```
pip install mlx-lm
mlx_lm.server --model mlx-community/Qwen3-8B-4bit --port 8080      # 16 GB Macs
# 32 GB: mlx-community/gemma-4-26b-a4b-it-4bit · 48 GB and up: mlx-community/Qwen3.8-27B-4bit
MODEL_URL=http://127.0.0.1:8080/v1 MODEL_NAME=mlx-community/Qwen3-8B-4bit node standin/server.mjs
```

It listens on `127.0.0.1:47821` only, answers only with the key in `~/.mlx-node/key` (made on first start), and refuses web pages and other host names. Without `MODEL_URL` it has no model, and the helper works on rules alone.

## Run the measurement

```
node harness/run.mjs --check                                  # every task fails before and passes with the known fix
node harness/run.mjs --selfcheck                              # one long command and one long log through the plugin; fails if nothing was trimmed
node harness/run.mjs --modes alone,mlx --runs 3 --small-runs 1 # sixteen tasks: the ten small ones and six where the plugin can act
sh harness/record.sh                                         # one task with Claude Code open in it, for a screen recording
```

Needs git, [uv](https://docs.astral.sh/uv/) and Claude Code. Each run starts a fresh agent in a clean copy of the repository; the hidden tests decide pass or fail. Results go to `harness/results/<time>/` (`runs.csv`, `summary.md`, one JSON per run). Tasks come from SWE-bench Lite (MIT).

## Measuring it yourself

- **What the agent reads from eight real test runs** ([harness/outputs](harness/outputs/README.md)): the eight bug-fix tasks, tests run the way an agent runs them, with and without the plugin's rules. All 16 runs: 24,549 → 17,821 estimated tokens (−27%); the 4 runs long enough to trim: 604 → 328 lines, 11,848 → 5,120 estimated tokens (−57%). Short output reaches the agent as it is. Raw outputs next to the numbers; reproduce with `node harness/outputs.mjs` (no model, no Mac, no plan usage).
- **What the plugin adds to every request** ([harness/context](harness/context/README.md)): about 150 tokens, measured from the size of a request (`node harness/overhead.mjs`): the skill's entry (~90, as `/context` shows) and the names of the five deferred tools (~60). The tools' definitions (706 tokens) load only when used; the hooks add nothing. Reproduce with `bash harness/context.sh` and `node harness/overhead.mjs`.

License: Apache-2.0. Not affiliated with Anthropic.
