import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  sanitizeCurrentComponents,
  buildCopilotUserPrompt,
  buildCopilotCacheKey,
  MAX_CURRENT_COMPONENTS_CHARS,
} from "@/lib/copilot-context";
import { COPILOT_SYSTEM_PROMPT } from "@/lib/copilot-prompt";

const page = [
  { type: "Header", title: "Pricing", size: "lg" },
  { type: "Grid", columns: 3, items: [{ type: "Card", title: "Starter" }] },
];

describe("Copilot edit context (follow-up prompts edit instead of replace)", () => {
  it("keeps component-shaped nodes and drops junk", () => {
    expect(sanitizeCurrentComponents([...page, null, "x", [1], { title: "no type" }])).toEqual(page);
  });

  it("returns null for missing, empty, non-array or oversized input", () => {
    expect(sanitizeCurrentComponents(undefined)).toBeNull();
    expect(sanitizeCurrentComponents([])).toBeNull();
    expect(sanitizeCurrentComponents({ type: "Header" })).toBeNull();
    const huge = [{ type: "Header", title: "x".repeat(MAX_CURRENT_COMPONENTS_CHARS + 1) }];
    expect(sanitizeCurrentComponents(huge)).toBeNull();
  });

  it("sends the plain prompt when there is no page, and the page plus request when there is", () => {
    expect(buildCopilotUserPrompt("Build a CRM", null)).toBe("Build a CRM");
    const msg = buildCopilotUserPrompt("Add a table below the cards", page);
    expect(msg).toContain("CURRENT_PAGE");
    expect(msg).toContain(JSON.stringify(page));
    expect(msg.indexOf("USER_REQUEST:")).toBeGreaterThan(msg.indexOf("CURRENT_PAGE"));
    expect(msg.endsWith("Add a table below the cards")).toBe(true);
  });

  it("cache key differs per page for the same follow-up prompt", () => {
    const plain = buildCopilotCacheKey("Add a table", null);
    const a = buildCopilotCacheKey("Add a table", page);
    const b = buildCopilotCacheKey("Add a table", [page[0]]);
    expect(new Set([plain, a, b]).size).toBe(3);
    expect(buildCopilotCacheKey("  add a TABLE!", page)).toBe(a);
  });

  it("cache key has a fixed length and holds no prompt text", () => {
    expect(buildCopilotCacheKey("Payroll for Jane Doe", page)).toMatch(/^copilot_cache:[0-9a-f]{64}$/);
  });

  it("no prompt text gives the cache key of a prompt with a page", () => {
    const pageHash = createHash("sha256").update(JSON.stringify(page)).digest("hex").slice(0, 16);
    expect(buildCopilotCacheKey(`Add a table:page:${pageHash}`)).not.toBe(buildCopilotCacheKey("Add a table", page));
  });

  it("system prompt tells the model how to edit a CURRENT_PAGE", () => {
    expect(COPILOT_SYSTEM_PROMPT).toContain("CURRENT_PAGE");
    expect(COPILOT_SYSTEM_PROMPT).toContain("Return the COMPLETE updated array");
  });
});
