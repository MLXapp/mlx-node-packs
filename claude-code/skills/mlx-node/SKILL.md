---
name: mlx-node
description: Use MLX Node, the open model running on this Mac, for reading and bulk work so less of it lands in your context. Use when exploring an unfamiliar code base, reading long logs or test output, or doing the same small task over many files.
---

MLX Node runs an open model on this Mac. Its tools (server `mlx-node`) read files on this Mac and return short answers, so you see less and the conversation stays small. They are helpers: you still decide, write and edit.

When to use which tool:

- **explore**: before reading several files to find something ("where is the retry logic", "which files handle auth"). Pass `root` (the project's absolute path) and, if you know it, a `glob`. You get an answer with `file:line` references; then read only the lines you need with a line range.
- **digest**: a long file or a long piece of text you only need part of (logs, build output, a large JSON). Give `focus` to say what you're after. Errors are kept word for word.
- **fetch**: when a result says it was trimmed and you need more, ask for the original by its id, ideally a line range.
- **map**: the same short instruction over many files (label, extract, summarise); one line back per file.
- **status**: check MLX Node is up and what it has handled today.

Long command output is trimmed on this Mac before you see it: failures and errors stay word for word, and the note at the end gives the id of the full original. If a trimmed result hides something you need, use **fetch**.

Don't use these tools to write or edit code, and don't rely on them for the final answer to the user: check what matters by reading the lines yourself. If a tool fails or MLX Node isn't running, carry on without it.
