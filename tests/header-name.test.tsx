import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const visitor = vi.hoisted(() => ({
  user: null as { fullName: string | null } | null,
  organization: null as { name: string } | null,
}));

vi.mock("@clerk/nextjs", () => ({
  UserButton: () => null,
  useUser: () => ({ user: visitor.user }),
  useOrganization: () => ({ organization: visitor.organization }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/templates" }));

import { AppHeader } from "@/components/layout/AppHeader";

/** The name in the pill at the top left, and the letter in front of it. */
function getPill() {
  const pill = renderToStaticMarkup(<AppHeader />).match(/bg-indigo-600[^>]*>([^<]*)<\/span><span[^>]*>([^<]*)<\/span>/);
  return { letter: pill?.[1], name: pill?.[2].replace("&#x27;", "'") };
}

describe("name in the header", () => {
  beforeEach(() => {
    visitor.user = null;
    visitor.organization = null;
  });

  it("names nobody for a guest", () => {
    expect(getPill()).toEqual({ letter: "W", name: "Workspace" });
  });

  it("names nobody for a person without a name", () => {
    visitor.user = { fullName: null };
    expect(getPill()).toEqual({ letter: "W", name: "Workspace" });
  });

  it("shows the own name of a person", () => {
    visitor.user = { fullName: "Ada Lovelace" };
    expect(getPill()).toEqual({ letter: "A", name: "Ada Lovelace's Workspace" });
  });

  it("shows the organization first", () => {
    visitor.user = { fullName: "Ada Lovelace" };
    visitor.organization = { name: "north Team" };
    expect(getPill()).toEqual({ letter: "N", name: "north Team" });
  });
});
