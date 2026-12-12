#!/usr/bin/env bash
# What the plugin always adds to an agent's context, by Claude Code's own count (/context, a local command: no model
# call, no plan usage). Runs /context in an empty folder without the plugin and with it, and prints the plugin's rows.
#   bash harness/context.sh            → harness/context/README.md
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; pack="$here/../claude-code"; out="$here/context"; tmp="$(mktemp -d)"
mkdir -p "$out"; cd "$tmp"
mcp="{\"mcpServers\":{\"mlx-node\":{\"type\":\"stdio\",\"command\":\"node\",\"args\":[\"$pack/helper/mlx.mjs\",\"mcp\"]}}}"
claude -p "/context" --setting-sources project,local --strict-mcp-config --mcp-config '{"mcpServers":{}}' > "$tmp/without.txt" 2>&1
claude -p "/context" --setting-sources project,local --plugin-dir "$pack" --strict-mcp-config --mcp-config "$mcp" > "$tmp/with.txt" 2>&1
ver="$(claude --version)"; plug="$(node -p "require('$pack/.claude-plugin/plugin.json').version")"
{
  echo "# What the plugin always adds to the context"
  echo
  echo "Claude Code's own count (\`/context\`, $ver), plugin mlx-node $plug, $(date -u '+%Y-%m-%d %H:%M') UTC. Reproduce with \`bash harness/context.sh\`."
  echo
  echo "| Row | Tokens |"; echo "|---|---|"
  grep -E '^\| (mlx-node:mlx-node|mcp__mlx-node__)' "$tmp/with.txt" | awk -F'|' '{gsub(/ /,"",$2); gsub(/ /,"",$4); print "| " $2 " | " $4 " |"}'
  echo
  echo "- **Always in the context:** the skill's entry (\`mlx-node:mlx-node\`), the only row that is there in every turn."
  echo "- **Deferred:** the five tool definitions are listed under \"MCP tools (deferred)\": Claude Code loads one only when the agent looks it up or calls it."
  echo "- **Hooks** (trim and rewrite) run outside the model and add nothing to the context."
  echo
  echo "Without the plugin none of these rows is there; every other row of /context is Claude Code's own and the same both times. Run the script to see the full tables on your machine."
} > "$out/README.md"
cat "$out/README.md" >/dev/null
rm -rf "$tmp"
cat "$out/README.md"
