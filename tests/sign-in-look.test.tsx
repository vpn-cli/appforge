import { expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ ClerkProvider: () => null }));
vi.mock("@/lib/fonts", () => ({ inter: {}, geist: {}, geistMono: {} }));
vi.mock("@vercel/analytics/next", () => ({ Analytics: () => null }));

import RootLayout from "@/app/layout";

it("mixes the Google button and the borders of the sign-in window from a color that changes with the theme", () => {
  // Clerk takes black when this is missing, and that is dark on dark
  expect(RootLayout({ children: null }).props.appearance.variables.colorNeutral).toBe("var(--foreground)");
});
