import { ComponentSchemas, validateComponentNode } from "./validation";

// Same limit as CopilotFloatingPill and actions/schema.ts
const ENTITY_NAME_MAX_LENGTH = 22;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTooLong(name: unknown): boolean {
  return typeof name === "string" && name.length > ENTITY_NAME_MAX_LENGTH;
}

function hasTooLongEntityName(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, child]) =>
      (key === "entity" && isTooLong(child)) ||
      (key === "entities" && isRecord(child) && Object.keys(child).some(isTooLong)) ||
      hasTooLongEntityName(child)
  );
}

/** Finds the JSON in an answer that may also hold a markdown fence or a short sentence. */
function parseAnswer(answer: string): unknown {
  const start = answer.search(/[[{]/);
  if (start === -1) return null;
  const end = answer.lastIndexOf(answer[start] === "[" ? "]" : "}");
  try {
    return JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
}

function getComponents(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!isRecord(parsed)) return [];
  const firstPage: unknown = Array.isArray(parsed.pages) ? parsed.pages[0] : undefined;
  if (isRecord(firstPage) && Array.isArray(firstPage.components)) return firstPage.components;
  if (Array.isArray(parsed.components)) return parsed.components;
  return [parsed];
}

/**
 * True when an answer is JSON but not a page, such as {"error":"I cannot help"}: it has parts,
 * and none of them is a known component. An empty list is a page (the user can ask for that).
 */
export function isNotAPage(components: unknown[]): boolean {
  return (
    components.length > 0 &&
    !components.some(
      (component) =>
        isRecord(component) &&
        typeof component.type === "string" &&
        Object.hasOwn(ComponentSchemas, component.type)
    )
  );
}

/**
 * True when the builder can put a complete model answer on the page as it is:
 * it parses, it has at least one component, and every component is valid.
 */
export function isUsableCopilotAnswer(answer: string): boolean {
  const parsed = parseAnswer(answer);
  const components = getComponents(parsed);
  return (
    components.length > 0 &&
    components.every((component) => validateComponentNode(component).valid) &&
    !hasTooLongEntityName(parsed)
  );
}
