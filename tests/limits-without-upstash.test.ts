import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => vi.fn());

vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    static slidingWindow = () => ({});
    static fixedWindow = () => ({});
    limit = limit;
  },
}));

describe("limits while Upstash does not answer", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://counter.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test");
    limit.mockReset().mockRejectedValue(new Error("max requests limit exceeded"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("people can still save their work, and the limit still counts", async () => {
    const { APP_WRITES_PER_MINUTE, checkAppWriteLimit, checkNewTablesLimit, checkRowWriteLimit } = await import(
      "@/lib/rate-limit"
    );

    expect((await checkAppWriteLimit("anna")).success).toBe(true);
    expect((await checkRowWriteLimit("anna")).success).toBe(true);
    expect((await checkNewTablesLimit("anna", 2)).success).toBe(true);
    expect(limit).toHaveBeenCalled();

    for (let i = 1; i < APP_WRITES_PER_MINUTE; i++) await checkAppWriteLimit("anna");
    expect((await checkAppWriteLimit("anna")).success).toBe(false);
    expect((await checkAppWriteLimit("ben")).success).toBe(true);
  });

  it("uses the shared counter again as soon as it answers", async () => {
    const { checkAppWriteLimit } = await import("@/lib/rate-limit");
    await checkAppWriteLimit("anna");
    limit.mockResolvedValue({ success: false, limit: 60, remaining: 0, reset: 0 });
    expect((await checkAppWriteLimit("anna")).success).toBe(false);
  });
});
