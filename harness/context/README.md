# What the plugin always adds to the context

Claude Code's own count (`/context`, 2.1.346 (Claude Code)), plugin mlx-node 0.1.1, 2026-12-12 09:52 UTC. Reproduce with `bash harness/context.sh`.

| Row | Tokens |
|---|---|
| mcp__mlx-node__digest | 162 |
| mcp__mlx-node__explore | 200 |
| mcp__mlx-node__fetch | 111 |
| mcp__mlx-node__map | 152 |
| mcp__mlx-node__status | 81 |
| mlx-node:mlx-node | ~90 |

- **Always in the context:** the skill's entry (`mlx-node:mlx-node`), the only row that is there in every turn.
- **Deferred:** the five tool definitions are listed under "MCP tools (deferred)": Claude Code loads one only when the agent looks it up or calls it.
- **Hooks** (trim and rewrite) run outside the model and add nothing to the context.

Without the plugin none of these rows is there; every other row of /context is Claude Code's own and the same both times. Run the script to see the full tables on your machine.
