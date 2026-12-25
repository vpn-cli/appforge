import { describe, it, expect } from "vitest";
import { normalizePromptForCache } from "@/lib/validation";

describe("normalizePromptForCache", () => {
  it("still gives one key to the same question in another spelling", () => {
    expect(normalizePromptForCache("  Build a\n\tCRM ?!. ")).toBe("build a crm");
    expect(normalizePromptForCache("Is 3.5 ok? Yes...")).toBe("is 3.5 ok? yes");
    expect(normalizePromptForCache("???")).toBe("");
  });

  it("stays fast for a long run of punctuation inside a text", () => {
    const start = performance.now();
    expect(normalizePromptForCache(`${".".repeat(100_000)}x`)).toHaveLength(100_001);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
