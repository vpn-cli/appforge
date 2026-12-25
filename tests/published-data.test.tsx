import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { FakeSupabase } from "./fixtures/fake-supabase";
import { DataTable, type DataTableColumn } from "@/registry/components/DataTable";

const OWNER = "user_owner";
let userId: string | null = null;
let db = new FakeSupabase();

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId })) }));
vi.mock("@/lib/insforge-server", () => ({ createInsforgeServer: vi.fn(async () => db) }));

import { GET } from "@/app/api/proxy/[appId]/[entity]/route";

const APP_ID = "11111111-2222-4333-8444-555555555555";
const PREFIX = `app_${APP_ID.replace(/-/g, "_")}_`;

const PERSON = {
  id: "00000000-0000-4000-8000-000000000001",
  created_at: "2026-12-01T10:00:00Z",
  name: "Ada",
  role: "Engineer",
  icon: "shield",
  salary: 91000,
};

const table = (columns?: unknown, extra: Record<string, unknown> = {}) => ({ type: "DataTable", entity: "people", columns, ...extra });

function publish(components: unknown[], secondPage: unknown[] = []) {
  const entities = { people: { name: "string", role: "string", icon: "string", salary: "number" }, notes: { text: "string" } };
  db.tables.apps[0].published_config = { app: "Team", entities, pages: [{ components }, { components: secondPage }] };
}

async function read(entity = "people", query = "") {
  const url = `http://localhost:3000/api/proxy/${APP_ID}/${entity}${query}`;
  return GET(new Request(url, { headers: { "x-real-ip": "198.51.100.5" } }), { params: Promise.resolve({ appId: APP_ID, entity }) });
}

beforeEach(() => {
  userId = null;
  db = new FakeSupabase({
    apps: [{ id: APP_ID, user_id: OWNER, published_config: null }],
    app_schemas: [
      { app_id: APP_ID, table_name: "people", schema_definition: { name: "TEXT", role: "TEXT", icon: "TEXT", salary: "NUMERIC" } },
      { app_id: APP_ID, table_name: "notes", schema_definition: { text: "TEXT" } },
    ],
    [`${PREFIX}people`]: [{ ...PERSON }],
    [`${PREFIX}notes`]: [{ id: "n1", text: "Only for the owner" }],
  });
});

describe("data of a published app for people who are not the owner", () => {
  it("gives only the columns that the published page shows", async () => {
    publish([table(["name", { key: "role", label: "Role", type: "text" }])]);
    const res = await read();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ name: "Ada", role: "Engineer" }]);
  });

  it("gives the same to a signed-in person who is not the owner", async () => {
    publish([table(["name"])]);
    userId = "user_other";
    expect(await (await read()).json()).toEqual([{ name: "Ada" }]);
  });

  it("adds the columns of all tables with the same entity, also inside cards and grids", async () => {
    publish([
      { type: "Card", content: [{ type: "Grid", items: [table(["name"])] }], footer: [table(["role"])] },
    ]);
    expect(await (await read()).json()).toEqual([{ name: "Ada", role: "Engineer" }]);
  });

  it.each([
    { name: "an entity without a table on the page", components: [table(["name"])] },
    { name: "a table that brings its own rows", components: [{ type: "DataTable", entity: "notes", columns: ["text"], data: [{ text: "Sample" }] }] },
  ])("refuses $name", async ({ components }) => {
    publish(components);
    const res = await read("notes");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it("refuses a table on a page that the published app does not show", async () => {
    publish([table(["name"])], [{ type: "DataTable", entity: "notes", columns: ["text"] }]);
    expect((await read("notes")).status).toBe(404);
  });

  it("does not sort by a column that the page does not show", async () => {
    publish([table(["name"])]);
    expect((await read("people", "?order=salary")).status).toBe(400);
    expect((await read("people", "?order=name")).status).toBe(200);
    expect((await read("people", "?order=created_at")).status).toBe(200);
  });

  it("tells shared caches not to keep the rows", async () => {
    publish([table(["name"])]);
    expect((await read()).headers.get("cache-control")).toBe("private, no-store");
  });

  it("still gives the owner every table and every column", async () => {
    publish([table(["name"])]);
    userId = OWNER;
    expect(await (await read()).json()).toEqual([PERSON]);
    expect(await (await read("notes")).json()).toEqual([{ id: "n1", text: "Only for the owner" }]);
    expect((await read("people", "?order=salary")).status).toBe(200);
  });

  it.each<{ name: string; columns: DataTableColumn[] }>([
    { name: "plain columns", columns: ["name", "role"] },
    { name: "columns in capitals", columns: [{ key: "Name", label: "Name" }] },
    { name: "an avatar with the icon of the row", columns: [{ key: "name", label: "Person", type: "avatar" }] },
    { name: "the id", columns: ["id", "salary"] },
    { name: "a column that does not exist", columns: ["nickname"] },
    { name: "no columns, so all of them", columns: [] },
  ])("draws the same table as with whole rows: $name", async ({ columns }) => {
    publish([table(columns)]);
    const rows = await (await read()).json();
    const draw = (data: Record<string, unknown>[]) => renderToString(<DataTable columns={columns} data={data} />);
    expect(draw(rows)).toBe(draw([PERSON]));
  });
});
