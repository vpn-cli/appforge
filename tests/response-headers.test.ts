import { describe, it, expect } from "vitest";
import type { NextConfig } from "next";
import nextConfig from "@/next.config";

describe("headers of every answer", () => {
  it("lets no other site show a page in a frame, guess file types or read full addresses", async () => {
    const rules = (await (nextConfig as NextConfig).headers?.()) ?? [];
    const all = rules.find((rule) => rule.source === "/:path*");
    expect(Object.fromEntries((all?.headers ?? []).map(({ key, value }) => [key, value]))).toEqual({
      "Content-Security-Policy": "frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
  });
});
