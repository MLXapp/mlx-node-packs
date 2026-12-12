// The Mac's model, through MLX Node's local port. The helper never runs a model itself.
import { node } from "./node.mjs";
import { count } from "./store.mjs";

let cache = { at: 0, model: null };

/** The model MLX Node has loaded for its owner, or null (not running, no model yet). Asked at most every 30 s. */
export async function modelReady() {
  if (Date.now() - cache.at < 30_000) return cache.model;
  const s = await node("/status", { ms: 800 });
  cache = { at: Date.now(), model: s?.model ?? null };
  return cache.model;
}

export async function ask(system, user, { maxTokens = 400, timeoutMs = 20_000 } = {}) {
  const j = await node("/v1/chat/completions", {
    ms: timeoutMs,
    body: {
      model: "local",
      temperature: 0,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    }
  });
  if (!j) throw new Error("MLX Node didn't answer (is it running, with its model loaded?)");
  const text = j.choices?.[0]?.message?.content ?? "";
  count("generated", j.usage?.completion_tokens ?? Math.ceil(text.length / 4));
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}
