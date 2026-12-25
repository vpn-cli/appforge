import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

const session = {
  access_token: "token-of-the-visitor",
  refresh_token: "r",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: "u" },
};
const cookie = {
  name: "sb-127-auth-token",
  value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
};
const setCookie = vi.fn();
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ getAll: () => [cookie], set: setCookie })) }));

import { createInsforgeServer } from "@/lib/insforge-server";

describe("database client of the server", () => {
  let authorization: string | null = null;

  beforeEach(() => {
    vi.stubEnv("TEST_SUPABASE_URL", "http://127.0.0.1:3745");
    vi.stubEnv("TEST_SUPABASE_SERVICE_ROLE_KEY", "server-key-for-tests");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: RequestInit) => {
        authorization = new Headers(init.headers).get("authorization");
        return new Response("[]", { headers: { "Content-Type": "application/json" } });
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("always asks with the key of the server, whatever cookies the visitor sends", async () => {
    const db = await createInsforgeServer();
    const { error } = await db.from("apps").select("id");
    expect(error).toBeNull();
    expect(authorization).toBe("Bearer server-key-for-tests");
    expect(setCookie).not.toHaveBeenCalled();
  });
});
