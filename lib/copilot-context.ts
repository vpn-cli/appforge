import { createHash } from "node:crypto";
import { normalizePromptForCache } from "./validation";
import { PROMPT_VERSION } from "./copilot-prompt";

/** Largest serialized page we will send back to the model as edit context. */
export const MAX_CURRENT_COMPONENTS_CHARS = 16000;

/**
 * Keeps only a plain array of component-like objects (each with a string `type`).
 * Anything else (wrong shape, too large, not serializable) yields null, which means
 * "no edit context": the copilot then generates a fresh page as before.
 */
export function sanitizeCurrentComponents(input: unknown): unknown[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const nodes = input.filter(
    (n) =>
      n !== null &&
      typeof n === "object" &&
      !Array.isArray(n) &&
      typeof (n as { type?: unknown }).type === "string"
  );
  if (nodes.length === 0) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(nodes);
  } catch {
    return null;
  }
  if (serialized.length > MAX_CURRENT_COMPONENTS_CHARS) return null;
  return nodes;
}

/**
 * Builds the user message sent to the model. With a current page, the model is asked
 * to return the complete updated page so follow-up prompts edit instead of wipe it.
 */
export function buildCopilotUserPrompt(prompt: string, currentComponents: unknown[] | null): string {
  if (!currentComponents || currentComponents.length === 0) return prompt;
  return [
    "CURRENT_PAGE (the JSON component array currently on the user's page):",
    JSON.stringify(currentComponents),
    "",
    "USER_REQUEST:",
    prompt,
  ].join("\n");
}

/**
 * Redis cache key for a copilot request. Includes the prompt version and, when edit
 * context is present, a hash of the current page, so the same follow-up prompt on two
 * different pages never shares a cached answer.
 */
export function buildCopilotCacheKey(prompt: string, currentComponents: unknown[] | null = null): string {
  const base = `copilot_cache:${PROMPT_VERSION}:${normalizePromptForCache(prompt)}`;
  if (!currentComponents || currentComponents.length === 0) return base;
  const pageHash = createHash("sha256").update(JSON.stringify(currentComponents)).digest("hex").slice(0, 16);
  return `${base}:page:${pageHash}`;
}
