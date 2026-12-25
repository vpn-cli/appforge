import { describe, it, expect, beforeEach, vi } from "vitest";
import { FakeSupabase } from "./fixtures/fake-supabase";

let userId = "user_a";
let person = 0;
let db = new FakeSupabase();

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId })) }));
vi.mock("@/lib/insforge-server", () => ({ createInsforgeServer: vi.fn(async () => db) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { createApp, createAppFromTemplate, publishAppConfig, renameApp, saveAppConfig } from "@/actions/apps";
import { syncAppSchema } from "@/actions/schema";
import { APPS_PER_PERSON, CONFIG_LIMITS, findConfigProblem } from "@/lib/config-limits";
import { NEW_TABLES_DAILY_LIMIT } from "@/lib/rate-limit";
import { TEMPLATES_DATA } from "@/lib/templates-data";

const APP_ID = "11111111-2222-4333-8444-555555555555";

const entitiesOf = (count: number, prefix = "entity") =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}_${i}`, { name: "string" }]));
const headers = (count: number) => Array.from({ length: count }, () => ({ type: "Header", title: "Title" }));
const nested = (levels: number) => {
  let node: Record<string, unknown> = { type: "Header", title: "Inside" };
  for (let level = 1; level < levels; level++) node = { type: "Card", content: [node] };
  return node;
};
const pageWith = (components: unknown[]) => ({ app: "Shop", pages: [{ components }] });

function storedApp(config: unknown = pageWith([])) {
  return { id: APP_ID, user_id: userId, name: "Shop", config, published_config: null };
}

beforeEach(() => {
  // A new person for each test, so the limits for a time start at zero
  userId = `user_${person++}`;
  db = new FakeSupabase({ apps: [storedApp()], app_schemas: [] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("limits for the config of an app", () => {
  const tooMuch = [
    { what: "too many entities", config: { ...pageWith([]), entities: entitiesOf(CONFIG_LIMITS.entities + 1) }, error: "This app has too many entities. The limit is 25." },
    {
      what: "too many fields",
      config: { ...pageWith([]), entities: { leads: Object.fromEntries(Array.from({ length: CONFIG_LIMITS.fields + 1 }, (_, i) => [`f${i}`, "string"])) } },
      error: "One entity has too many fields. The limit is 50.",
    },
    { what: "too many components", config: pageWith(headers(CONFIG_LIMITS.components + 1)), error: "This app has too many components. The limit is 500." },
    { what: "nesting too deep", config: pageWith([nested(CONFIG_LIMITS.depth + 1)]), error: "The components are nested too deeply. The limit is 10 levels." },
    { what: "too much text", config: pageWith([{ type: "Header", title: "x".repeat(CONFIG_LIMITS.chars) }]), error: "This app is too large. The limit is 250,000 characters." },
  ];

  it.each(tooMuch)("refuses $what before anything is written", async ({ config, error }) => {
    const before = structuredClone(db.tables.apps);
    for (const action of [saveAppConfig, publishAppConfig]) {
      expect(await action(APP_ID, JSON.stringify(config))).toEqual({ success: false, error, status: 400 });
    }
    expect(db.tables.apps).toEqual(before);
    expect(db.ddl).toEqual([]);
  });

  it("measures a config that is nested thousands of levels deep", async () => {
    const config = `{"pages":[{"components":[${'{"type":"Card","content":['.repeat(8000)}${"]}".repeat(8000)}]}]}`;
    expect((await saveAppConfig(APP_ID, config)).success).toBe(false);
  });

  it("accepts an app exactly at the limits", async () => {
    const config = {
      ...pageWith([...headers(CONFIG_LIMITS.components - CONFIG_LIMITS.depth), nested(CONFIG_LIMITS.depth)]),
      entities: entitiesOf(CONFIG_LIMITS.entities),
    };
    expect(await saveAppConfig(APP_ID, JSON.stringify(config))).toEqual({ success: true });
    expect(db.ddl).toHaveLength(CONFIG_LIMITS.entities);
  });

  it.each(TEMPLATES_DATA.map((template) => ({ id: template.id, config: template.config })))(
    "saves and publishes the template $id, far below every limit",
    async ({ config }) => {
      expect(await saveAppConfig(APP_ID, JSON.stringify(config))).toEqual({ success: true });
      expect(await publishAppConfig(APP_ID, JSON.stringify(config))).toEqual({ success: true });
      expect(JSON.stringify(config).length).toBeLessThan(CONFIG_LIMITS.chars / 50);
    }
  );

  it("still saves an app with mistakes in it, as the builder promises", async () => {
    const config = { ...pageWith([{ type: "Chart" }, { type: "Header", colour: "red" }, "text"]), version: 2, theme: { dark: true } };
    expect(await saveAppConfig(APP_ID, JSON.stringify(config))).toEqual({ success: true });
    expect((await publishAppConfig(APP_ID, JSON.stringify(config))).success).toBe(true);
  });

  it("lets an app that is already over a limit be edited and made smaller, but not grow", async () => {
    const size = CONFIG_LIMITS.components + 20;
    db.tables.apps = [storedApp(pageWith(headers(size)))];
    const edited = headers(size);
    edited[0].title = "A new title";

    expect((await saveAppConfig(APP_ID, JSON.stringify(pageWith(edited)))).success).toBe(true);
    expect((await saveAppConfig(APP_ID, JSON.stringify(pageWith(headers(size + 1))))).success).toBe(false);
    expect((await publishAppConfig(APP_ID, JSON.stringify(pageWith(headers(size - 1))))).success).toBe(true);
  });

  it.each(["5", '"text"', "null", "[]", "true"])("refuses %s, which is JSON but not an app", async (config) => {
    expect((await saveAppConfig(APP_ID, config)).success).toBe(false);
    expect((await publishAppConfig(APP_ID, config)).success).toBe(false);
    expect(db.tables.apps).toEqual([storedApp()]);
  });

  it("checks the entities again when only the tables are asked for", async () => {
    const res = await syncAppSchema(APP_ID, entitiesOf(CONFIG_LIMITS.entities + 1), userId);
    expect(res).toEqual({ success: false, message: "This app has too many entities. The limit is 25." });
    expect(db.ddl).toEqual([]);
  });

  it("does not count id and created_at as fields, since every table has them", () => {
    const fields = Object.fromEntries(Array.from({ length: CONFIG_LIMITS.fields }, (_, i) => [`f${i}`, "string"]));
    expect(findConfigProblem({ entities: { leads: { id: "string", created_at: "date", ...fields } } })).toBeNull();
  });
});

describe("limits for one person", () => {
  it("stops new apps at the limit and says so", async () => {
    const error = "You have reached the limit of 100 apps. Please delete an app that you no longer need.";
    db.tables.apps = Array.from({ length: APPS_PER_PERSON - 1 }, () => ({ ...storedApp(), id: db.newId() }));
    await expect(createApp("One more")).rejects.toThrow("REDIRECT /builder/");
    expect(await createApp("Too many")).toEqual({ success: false, error });
    expect(await createAppFromTemplate("crm")).toEqual({ success: false, error });
    expect(db.tables.apps).toHaveLength(APPS_PER_PERSON);
  });

  it("does not count the apps of other people", async () => {
    db.tables.apps = Array.from({ length: APPS_PER_PERSON + 5 }, () => ({ ...storedApp(), id: db.newId(), user_id: "another" }));
    await expect(createApp()).rejects.toThrow("REDIRECT /builder/");
  });

  it("stops new tables for the day, but keeps the tables that exist", async () => {
    const perApp = CONFIG_LIMITS.entities;
    for (let round = 0; round < NEW_TABLES_DAILY_LIMIT / perApp; round++) {
      db.tables.app_schemas = [];
      expect((await syncAppSchema(APP_ID, entitiesOf(perApp, `r${round}`), userId)).success).toBe(true);
    }
    expect(db.ddl).toHaveLength(NEW_TABLES_DAILY_LIMIT);

    const known = await syncAppSchema(APP_ID, entitiesOf(perApp, "r3"), userId);
    expect(known.success).toBe(true);
    const more = await syncAppSchema(APP_ID, { one_more: { name: "string" } }, userId);
    expect(more).toEqual({ success: false, message: "You have made too many new tables today. Please try again tomorrow." });
    expect(db.ddl).not.toContain("one_more");
  });

  it("counts new tables for the person who is signed in, not for the name in the call", async () => {
    for (let round = 0; round < 6; round++) {
      db.tables.app_schemas = [];
      await syncAppSchema(APP_ID, entitiesOf(CONFIG_LIMITS.entities, `r${round}`), `someone_else_${round}`);
    }
    expect(db.ddl).toHaveLength(NEW_TABLES_DAILY_LIMIT);
  });

  it("slows down a person who saves without a pause", async () => {
    const save = () => saveAppConfig(APP_ID, JSON.stringify(pageWith([])));
    // Faster than anyone can press the button
    for (let i = 0; i < 30; i++) expect((await save()).success).toBe(true);
    let last = await save();
    for (let i = 0; i < 60 && last.success; i++) last = await save();
    expect(last).toMatchObject({ success: false, status: 429, error: "Too many changes in a short time. Please wait a minute and try again." });
  });

  it("shortens a name to 100 characters", async () => {
    await renameApp(APP_ID, `  ${"n".repeat(5000)}`);
    expect(db.tables.apps[0].name).toBe("n".repeat(100));
  });
});
