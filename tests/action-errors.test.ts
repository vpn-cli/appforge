import { describe, it, expect, beforeEach, vi } from "vitest";
import { FakeSupabase } from "./fixtures/fake-supabase";

let db = new FakeSupabase();

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId: "user_errors" })) }));
vi.mock("@/lib/insforge-server", () => ({ createInsforgeServer: vi.fn(async () => db) }));

import { publishAppConfig, renameApp, saveAppConfig } from "@/actions/apps";
import { syncAppSchema } from "@/actions/schema";

const APP_ID = "11111111-2222-4333-8444-555555555555";
const DETAILS = "connection to server at db.internal (10.0.0.5), port 5432 failed";
const config = JSON.stringify({ app: "Shop", pages: [] });

describe("error texts of the actions", () => {
  beforeEach(() => {
    db = new FakeSupabase({ apps: [{ id: APP_ID, user_id: "user_errors", config: {} }], app_schemas: [] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("does not show details of the database when an app cannot be written", async () => {
    db.errors.apps = { code: "08006", message: DETAILS };
    expect(await saveAppConfig(APP_ID, config)).toEqual({ success: false, error: "Failed to save config. Please try again." });
    expect(await publishAppConfig(APP_ID, config)).toEqual({ success: false, error: "Failed to publish app. Please try again." });
    await expect(renameApp(APP_ID, "Store")).rejects.toThrow(/^Failed to rename app$/);
  });

  it("does not show details of the database when a table cannot be made", async () => {
    db.errors.execute_app_ddl = { code: "53100", message: DETAILS };
    expect(await syncAppSchema(APP_ID, { leads: { name: "string" } }, "user_errors")).toEqual({
      success: false,
      message: "The tables of this app could not be updated. Please try again.",
    });
    db.errors = { app_schemas: { code: "08006", message: DETAILS } };
    expect((await syncAppSchema(APP_ID, { leads: { name: "string" } }, "user_errors")).message).not.toContain("db.internal");
  });

  it("still explains a change that a table does not allow", async () => {
    // P0001: a text that sql/rpc_ddl.sql writes for the owner of the app
    const message = 'Cannot change type of existing column "value" from "text" to "numeric".';
    db.errors.execute_app_ddl = { code: "P0001", message };
    expect(await syncAppSchema(APP_ID, { leads: { value: "number" } }, "user_errors")).toEqual({ success: false, message });
  });
});
