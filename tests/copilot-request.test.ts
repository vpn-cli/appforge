import { describe, it, expect, beforeEach, vi } from "vitest";
import { checkGuestCopilotLimit, resetGuestCopilotLimitsForTesting } from "@/lib/rate-limit";
import { MAX_PROMPT_CHARS } from "@/lib/copilot-context";

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: null })),
}));

vi.mock("@/lib/copilot-pipeline", () => ({
  createCopilotStream: vi.fn(() => new ReadableStream({ start: (controller) => controller.close() })),
}));

import { POST } from "@/app/api/copilot/route";
import { createCopilotStream } from "@/lib/copilot-pipeline";

const GUEST_IP = "198.51.100.77";

function ask(body: unknown) {
  return POST(
    new Request("http://localhost:3000/api/copilot", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": GUEST_IP },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

describe("Copilot request check", () => {
  beforeEach(() => {
    resetGuestCopilotLimitsForTesting();
    vi.stubEnv("GROQ_API_KEY", "fake-key-for-tests");
    vi.mocked(createCopilotStream).mockClear();
  });

  it.each([
    { name: "a list of messages", prompt: [{ role: "user", content: "Build a CRM" }] },
    { name: "an object", prompt: { text: "Build a CRM" } },
    { name: "a number", prompt: 12 },
  ])("refuses $name as a prompt", async ({ prompt }) => {
    const res = await ask({ prompt });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "The prompt must be text." });
    expect(createCopilotStream).not.toHaveBeenCalled();
  });

  it.each([{ body: {} }, { body: { prompt: "" } }, { body: { prompt: "   " } }, { body: null }, { body: [] }])(
    "asks for a prompt when the body is $body",
    async ({ body }) => {
      const res = await ask(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Missing prompt" });
    }
  );

  it("refuses a prompt above the highest length and accepts one at it", async () => {
    const tooLong = await ask({ prompt: "a".repeat(MAX_PROMPT_CHARS + 1) });
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).error).toBe("This prompt is too long. Please keep it under 4,000 characters.");
    expect(createCopilotStream).not.toHaveBeenCalled();

    const longest = await ask({ prompt: "a".repeat(MAX_PROMPT_CHARS) });
    expect(longest.status).toBe(200);
    expect(createCopilotStream).toHaveBeenCalledTimes(1);
  });

  it("answers a body that is not JSON with 400 and a fixed text", async () => {
    const res = await ask("{ not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON body" });
  });

  it("does not count refused prompts against the limits of a guest", async () => {
    for (let i = 0; i < 6; i++) await ask({ prompt: ["not text"] });
    expect((await checkGuestCopilotLimit(GUEST_IP)).remaining).toBe(4);
  });

  it("sends the prompt and the current page of the builder on to the model", async () => {
    const page = [{ type: "Header", title: "Pricing", size: "lg" }];
    const res = await ask({ prompt: "Add a table", currentComponents: page });
    expect(res.status).toBe(200);
    const { prompt } = vi.mocked(createCopilotStream).mock.calls[0][0];
    expect(prompt).toContain(JSON.stringify(page));
    expect(prompt.endsWith("Add a table")).toBe(true);
  });

  it("hides internal errors behind a fixed text", async () => {
    vi.mocked(createCopilotStream).mockImplementationOnce(() => {
      throw new Error("connect ECONNREFUSED 10.0.0.5:6379");
    });
    const res = await ask({ prompt: "Build a CRM" });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Copilot could not answer. Please try again." });
  });
});
