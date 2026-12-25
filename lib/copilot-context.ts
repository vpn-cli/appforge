import { createHash } from "node:crypto";
import { normalizePromptForCache } from "./validation";
import { PROMPT_VERSION } from "./copilot-prompt";

/** Largest serialized page we will send back to the model as edit context. */
export const MAX_CURRENT_COMPONENTS_CHARS = 16000;

/** Two full pages of text. The longest prompt in evals/benchmark-prompts.json has 132 characters. */
export const MAX_PROMPT_CHARS = 4000;

export type CopilotRequest =
  | { error: string }
  | { error?: undefined; prompt: string; currentComponents: unknown[] | null };

/** Checks the body of a request before anything is counted or sent. The builder shows the error text. */
export function parseCopilotRequest(body: unknown): CopilotRequest {
  const { prompt, currentComponents } = (body ?? {}) as { prompt?: unknown; currentComponents?: unknown };
  if (prompt === undefined || prompt === null) return { error: "Missing prompt" };
  if (typeof prompt !== "string") return { error: "The prompt must be text." };
  if (!prompt.trim()) return { error: "Missing prompt" };
  if (prompt.length > MAX_PROMPT_CHARS) {
    return { error: `This prompt is too long. Please keep it under ${MAX_PROMPT_CHARS.toLocaleString("en-US")} characters.` };
  }
  return { prompt, currentComponents: sanitizeCurrentComponents(currentComponents) };
}

/**
 * Room for an answer: 5,000 tokens is about 15,000 characters, as much as the largest page above,
 * and 2.5 times the longest answer in the evals (1,997 tokens). With the system prompt it also
 * stays below the 8,000 tokens a minute of the Groq base plan.
 */
const NEW_PAGE_OUTPUT_TOKENS = 5000;

/** An edit returns the whole page again, so its answer may be longer by the page that was sent. */
export function getMaxOutputTokens(currentComponents: unknown[] | null): number {
  const pageChars = currentComponents ? JSON.stringify(currentComponents).length : 0;
  return NEW_PAGE_OUTPUT_TOKENS + Math.ceil(pageChars / 3);
}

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
