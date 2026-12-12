#!/bin/sh
# A real agent at work with MLX Node counting, for a screen recording: one task where the plugin acts (a verbose CI run
# with the failure among hundreds of passing lines), Claude Code started in it with this checkout's plugin, MLX Node's
# panel open beside it. Nothing is installed into your own Claude Code settings.
#   sh harness/record.sh [task]      (default suite-pytest-dev__pytest-7432)
set -e
cd "$(dirname "$0")/.."
TASK="${1:-suite-pytest-dev__pytest-7432}"
command -v uv >/dev/null || { echo "Install uv first: curl -LsSf https://astral.sh/uv/install.sh | sh"; exit 1; }
command -v claude >/dev/null || { echo "Claude Code isn't on PATH"; exit 1; }
PACK="$(pwd)/claude-code"
J=$(node harness/run.mjs --prepare "$TASK")
DIR=$(printf '%s' "$J" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.parse(s).dir))')
PROMPT=$(printf '%s' "$J" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.parse(s).prompt))')
cd "$DIR"
clear
exec claude --plugin-dir "$PACK" --permission-mode acceptEdits "$PROMPT"
