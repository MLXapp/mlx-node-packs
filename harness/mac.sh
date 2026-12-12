#!/bin/sh
# One command on a Mac: pick the model for this Mac's memory, start mlx_lm.server and the stand-in, check the tasks,
# then run the measurement (3 runs, both modes). Stops both servers at the end. Results in harness/results/.
set -e
cd "$(dirname "$0")/.."
MEM=$(( $(sysctl -n hw.memsize) / 1073741824 ))
if [ "$MEM" -ge 48 ]; then MODEL=mlx-community/Qwen3.8-27B-4bit
elif [ "$MEM" -ge 32 ]; then MODEL=mlx-community/gemma-4-26b-a4b-it-4bit
else MODEL=mlx-community/Qwen3-8B-4bit; fi
echo "This Mac: ${MEM} GB · model ${MODEL}"
command -v uv >/dev/null || { echo "Install uv first: curl -LsSf https://astral.sh/uv/install.sh | sh"; exit 1; }
command -v claude >/dev/null || { echo "Claude Code isn't on PATH"; exit 1; }
[ -d .mlx-venv ] || uv venv -q -p 3.12 .mlx-venv
uv pip install -q -p .mlx-venv/bin/python mlx-lm
.mlx-venv/bin/mlx_lm.server --model "$MODEL" --port 8080 > /tmp/mlx-lm-server.log 2>&1 &
LM=$!
MODEL_URL=http://127.0.0.1:8080/v1 MODEL_NAME="$MODEL" node standin/server.mjs > /tmp/mlx-standin.log 2>&1 &
SI=$!
trap 'kill $LM $SI 2>/dev/null' EXIT
echo "Waiting for the model to load…"
until curl -s -m 2 http://127.0.0.1:8080/v1/models >/dev/null; do sleep 2; done
node harness/run.mjs --check
node harness/run.mjs --modes alone,mlx --runs "${RUNS:-3}" ${CLAUDE_MODEL:+--model $CLAUDE_MODEL}
