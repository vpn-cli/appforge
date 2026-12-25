import { describe, it, expect, beforeEach, vi } from "vitest";

// Upstash is replaced by counters in memory, so the cache and every limiter of the route really run.
const { cache, counters } = vi.hoisted(() => {
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  return { cache: new Map<string, string>(), counters: new Map<string, number>() };
});

vi.mock("@upstash/redis", () => ({
  Redis: class {
    get = async (key: string) => cache.get(key) ?? null;
    set = async (key: string, value: string) => cache.set(key, value);
  },
}));

vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    static slidingWindow = (max: number) => max;
    static fixedWindow = (max: number) => max;
    max: number;
    prefix: string;
    constructor(options: { limiter: number; prefix?: string }) {
      this.max = options.limiter;
      this.prefix = options.prefix ?? "pace";
    }
    async limit(key: string) {
      const id = `${this.prefix}|${key}`;
      const count = (counters.get(id) ?? 0) + 1;
      counters.set(id, count);
      return { success: count <= this.max, limit: this.max, remaining: Math.max(0, this.max - count), reset: 1 };
    }
  },
}));

let userId: string | null = null;
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId })) }));

vi.mock("@/lib/copilot-pipeline", () => ({
  createCopilotStream: vi.fn(() => new ReadableStream({ start: (controller) => controller.close() })),
}));

import { POST } from "@/app/api/copilot/route";
import { createCopilotStream } from "@/lib/copilot-pipeline";
import { buildCopilotCacheKey } from "@/lib/copilot-context";
import { DEFAULT_SITE_COPILOT_DAILY_CAP, DEFAULT_USER_COPILOT_DAILY_LIMIT } from "@/lib/rate-limit";

function ask(prompt: string, ip = "198.51.100.1") {
  return POST(
    new Request("http://localhost:3000/api/copilot", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": ip },
      body: JSON.stringify({ prompt }),
    })
  );
}

/** The limit for one minute has its own test; here a new minute starts before each request. */
async function askInNewMinute(prompt: string, ip?: string) {
  for (const id of counters.keys()) if (id.startsWith("pace|")) counters.delete(id);
  return ask(prompt, ip);
}

function countOf(prefix: string) {
  return [...counters].filter(([id]) => id.startsWith(`${prefix}|`)).reduce((sum, [, count]) => sum + count, 0);
}

describe("daily limits of Copilot", () => {
  beforeEach(() => {
    cache.clear();
    counters.clear();
    userId = null;
    vi.stubEnv("GROQ_API_KEY", "fake-key-for-tests");
    vi.mocked(createCopilotStream).mockClear();
  });

  it("stops one signed-in person after the daily limit, but not another one", async () => {
    userId = "user_a";
    for (let i = 0; i < DEFAULT_USER_COPILOT_DAILY_LIMIT; i++) {
      expect((await askInNewMinute(`page ${i}`)).status).toBe(200);
    }
    const refused = await askInNewMinute("one more page");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({
      error: "You have reached today's limit for Copilot. Please try again tomorrow.",
      code: "DAILY_LIMIT",
      reason: "user_daily_limit",
    });
    expect(createCopilotStream).toHaveBeenCalledTimes(DEFAULT_USER_COPILOT_DAILY_LIMIT);

    userId = "user_b";
    expect((await askInNewMinute("a page of another person")).status).toBe(200);
  });

  it("stops everyone once the whole site has used its day", async () => {
    let answered = 0;
    let refused: Response | null = null;
    for (let i = 0; i <= DEFAULT_SITE_COPILOT_DAILY_CAP && !refused; i++) {
      userId = `user_${i % 40}`;
      const res = await askInNewMinute(`page ${i}`);
      if (res.status === 200) answered++;
      else refused = res;
    }
    expect(answered).toBe(DEFAULT_SITE_COPILOT_DAILY_CAP);
    expect(refused?.status).toBe(429);
    expect(await refused?.json()).toMatchObject({
      error: "Copilot has reached its limit for today. Please try again tomorrow.",
      reason: "site_daily_cap",
    });

    userId = null;
    const guest = await askInNewMinute("a page for a guest");
    expect(guest.status).toBe(429);
    // Signing in would not help here, so the guest must not be sent to the login
    expect((await guest.json()).code).toBe("DAILY_LIMIT");
  });

  it("answers from the cache without counting", async () => {
    cache.set(buildCopilotCacheKey("Build a CRM"), '[{"type":"Header","title":"CRM"}]');
    for (let i = 0; i < 8; i++) {
      const res = await ask("Build a CRM");
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("CRM");
    }
    expect(countOf("appforge:guest_copilot_ip")).toBe(0);
    expect(countOf("appforge:site_copilot_daily")).toBe(0);
    expect(createCopilotStream).not.toHaveBeenCalled();
  });

  it("keeps the limit for one minute on cached answers too", async () => {
    cache.set(buildCopilotCacheKey("Build a CRM"), '[{"type":"Header","title":"CRM"}]');
    for (let i = 0; i < 20; i++) expect((await ask("Build a CRM")).status).toBe(200);
    expect((await ask("Build a CRM")).status).toBe(429);
  });

  it("does not take from the day of the site for a refused guest", async () => {
    for (let i = 0; i < 12; i++) await askInNewMinute(`page ${i}`);
    expect(countOf("appforge:site_copilot_daily")).toBe(5);
  });

  it("writes no prompt text into the log for a cached answer", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    cache.set(buildCopilotCacheKey("Payroll for Jane Doe"), '[{"type":"Header","title":"Payroll"}]');
    await ask("Payroll for Jane Doe");
    expect(log.mock.calls.flat().join(" ").toLowerCase()).not.toContain("jane doe");
    log.mockRestore();
  });
});

describe("length of an answer", () => {
  beforeEach(() => {
    cache.clear();
    counters.clear();
    userId = "user_a";
    vi.stubEnv("GROQ_API_KEY", "fake-key-for-tests");
    vi.stubEnv("GEMINI_API_KEY", "fake-key-for-tests");
    vi.mocked(createCopilotStream).mockClear();
  });

  it("gives each model a highest answer length, with room to think for Gemini", async () => {
    await ask("Build a CRM");
    const { providers } = vi.mocked(createCopilotStream).mock.calls[0][0];
    // The longest answer in evals/results-groq-20b.json has 1,997 tokens
    expect(providers.map((p) => p.maxOutputTokens)).toEqual([5000, 5000 + 8192]);
  });

  it("adds room to repeat the page that is sent along", async () => {
    const page = [{ type: "Header", title: "x".repeat(15_000) }];
    await POST(
      new Request("http://localhost:3000/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Add a table", currentComponents: page }),
      })
    );
    const { providers } = vi.mocked(createCopilotStream).mock.calls[0][0];
    expect(providers[0].maxOutputTokens).toBeGreaterThan(5000 + 15_000 / 3);
    expect(providers[0].maxOutputTokens).toBeLessThan(11_000);
  });
});
