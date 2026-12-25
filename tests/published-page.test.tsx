import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FakeSupabase } from "./fixtures/fake-supabase";

const APP_ID = "11111111-2222-4333-8444-555555555555";
let db = new FakeSupabase();

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId: null })) }));
vi.mock("@/lib/insforge-server", () => ({ createInsforgeServer: vi.fn(async () => db) }));
vi.mock("@/components/layout/Navbar", () => ({ Navbar: () => <nav>NAVBAR</nav> }));
vi.mock("@/components/layout/Footer", () => ({ Footer: () => <footer>FOOTER</footer> }));

import LiveAppPage from "@/app/apps/[appId]/page";
import { RenderNode } from "@/registry";
import { validateComponentNode } from "@/lib/validation";

async function open(components: unknown[]) {
  db = new FakeSupabase({ apps: [{ id: APP_ID, published_config: { app: "Shop", pages: [{ components }] } }] });
  return renderToStaticMarkup(await LiveAppPage({ params: Promise.resolve({ appId: APP_ID }) }));
}

describe("published app page", () => {
  it("keeps everything of the app inside one box of its own", async () => {
    const html = await open([
      { type: "Header", title: "First part" },
      { type: "Grid", className: "fixed inset-0 z-50 bg-background", items: [{ type: "Header", title: "Second part" }] },
    ]);

    const box = html.match(/<div class="([^"]*\[contain:layout_paint\][^"]*)">/);
    expect(box?.[1].split(" ")).toEqual(expect.arrayContaining(["isolate", "[contain:layout_paint]"]));
    const start = html.indexOf(box![0]);
    for (const part of ["First part", "fixed inset-0 z-50", "Second part"]) expect(html.indexOf(part)).toBeGreaterThan(start);
    // The parts of the site itself stay outside
    for (const part of ["NAVBAR", "Live Environment"]) expect(html.indexOf(part)).toBeLessThan(start);
    expect(html).toContain("</main><footer>");
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "treats the type name %s as an unknown component",
    async (type) => {
      const node = JSON.parse(`{"type":"${type}","title":"x"}`);
      expect(validateComponentNode(node)).toMatchObject({
        valid: false,
        issues: [{ path: "type", message: `Unknown component type '${type}'` }],
      });
      expect(renderToStaticMarkup(<RenderNode config={node} />)).toContain("Unknown Component Type:");
      expect(await open([node, { type: "Header", title: "Still here" }])).toContain("Still here");
    }
  );
});
