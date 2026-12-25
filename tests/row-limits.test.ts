import { describe, it, expect, beforeEach, vi } from "vitest";
import { FakeSupabase } from "./fixtures/fake-supabase";

let userId = "user_a";
let person = 0;
let db = new FakeSupabase();

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId })) }));
vi.mock("@/lib/insforge-server", () => ({ createInsforgeServer: vi.fn(async () => db) }));

import { DELETE, GET, POST, PUT } from "@/app/api/proxy/[appId]/[entity]/route";
import { ROW_LIMITS } from "@/lib/row-limits";
import { ROW_WRITES_PER_MINUTE } from "@/lib/rate-limit";

const APP_ID = "11111111-2222-4333-8444-555555555555";
const TABLE = `app_${APP_ID.replace(/-/g, "_")}_leads`;
const params = { params: Promise.resolve({ appId: APP_ID, entity: "leads" }) };

function call(method: "GET" | "POST" | "PUT" | "DELETE", body?: unknown, query = "") {
  const request = new Request(`http://localhost:3000/api/proxy/${APP_ID}/leads${query}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { GET, POST, PUT, DELETE }[method](request, params);
}

const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `row-${i}`, name: `Lead ${i}` }));

beforeEach(() => {
  userId = `row_user_${person++}`;
  db = new FakeSupabase({
    apps: [{ id: APP_ID, user_id: userId, published_config: null }],
    app_schemas: [{ app_id: APP_ID, table_name: "leads", schema_definition: { name: "TEXT", notes: "TEXT", value: "NUMERIC" } }],
    [TABLE]: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("limits for the rows of a table", () => {
  it("fills a table up to the limit and then refuses new rows, but not changes", async () => {
    db.tables[TABLE] = rows(ROW_LIMITS.perTable - 1);
    expect((await call("POST", { name: "The last one" })).status).toBe(201);

    const refused = await call("POST", { name: "One too many" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "This table is full. The limit is 2,000 rows." });
    expect(db.tables[TABLE]).toHaveLength(ROW_LIMITS.perTable);

    expect((await call("PUT", { name: "A new name" }, "?id=row-1")).status).toBe(200);
    expect((await call("DELETE", undefined, "?id=row-1")).status).toBe(200);
    expect((await call("POST", { name: "Room again" })).status).toBe(201);
  });

  it("still reads a table that is already over the limit", async () => {
    db.tables[TABLE] = rows(ROW_LIMITS.perTable + 10);
    expect(await (await call("GET")).json()).toHaveLength(100);
    expect((await call("POST", { name: "More" })).status).toBe(400);
  });

  it("refuses a row that is too large, new or changed", async () => {
    db.tables[TABLE] = rows(1);
    const large = { notes: "x".repeat(ROW_LIMITS.chars) };
    for (const res of [await call("POST", large), await call("PUT", large, "?id=row-0")]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "This row is too large. The limit is 10,000 characters." });
    }
    expect(db.tables[TABLE]).toEqual(rows(1));
    expect((await call("POST", { notes: "x".repeat(5000) })).status).toBe(201);
  });

  it("lets a row that is already too large be changed, as long as it does not grow", async () => {
    const size = ROW_LIMITS.chars + 500;
    db.tables[TABLE] = [{ id: "old", notes: "x".repeat(size) }];
    expect((await call("PUT", { notes: "y".repeat(size) }, "?id=old")).status).toBe(200);
    expect((await call("PUT", { notes: "y".repeat(size + 1) }, "?id=old")).status).toBe(400);
  });

  it("stops a person who writes without a pause", async () => {
    for (let i = 0; i < ROW_WRITES_PER_MINUTE; i++) expect((await call("POST", { name: `Lead ${i}` })).status).toBe(201);
    const refused = await call("POST", { name: "Too fast" });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Too many changes. Please try again later." });
    expect((await call("GET")).status).toBe(200);
  });
});

describe("error texts of the data route", () => {
  const secret = 'duplicate key value violates unique constraint "app_1_leads_pkey" on host db.internal';

  it.each([
    { code: "23505", error: "The data could not be read or saved. Please try again." },
    { code: "22P02", error: "A value does not fit the type of its column." },
  ])("shows a fixed text for the database error $code", async ({ code, error }) => {
    db.errors[TABLE] = { code, message: secret };
    for (const res of [
      await call("GET"),
      await call("POST", { name: "Ada" }),
      await call("PUT", { name: "Ada" }, "?id=row-1"),
      await call("DELETE", undefined, "?id=row-1"),
    ]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error });
    }
  });

  it("says when there is no record with the id", async () => {
    const res = await call("PUT", { name: "Ada" }, "?id=missing");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "There is no record with this id." });
  });

  it("still names a table that is registered but not there", async () => {
    db.errors[TABLE] = { code: "PGRST205", message: "Could not find the table in the schema cache" };
    const res = await call("GET");
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("registered in schema but physical table does not exist");
  });
});
