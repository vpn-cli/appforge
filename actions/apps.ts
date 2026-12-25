"use server";

import { createInsforgeServer } from "@/lib/insforge-server";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { syncAppSchema } from "@/actions/schema";
import { normalizeConfigFieldNames } from "@/lib/config-normalizer";
import { isSandboxAppId } from "@/lib/sandbox";
import { APPS_PER_PERSON, findConfigProblem, isRecord } from "@/lib/config-limits";
import { checkAppWriteLimit, TOO_MANY_CHANGES } from "@/lib/rate-limit";

/**
 * Resolves the authenticated user ID.
 * The development bypass is strictly opt-in via DEV_AUTH_BYPASS=true and is hard-blocked in production.
 */
function isDevAuthBypassEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.DEV_AUTH_BYPASS === "true";
}

async function getAuthOrBypass() {
  if (isDevAuthBypassEnabled()) {
    return { userId: "dev-bypass-user", isBypass: true };
  }

  const { userId } = await auth();
  if (userId) return { userId, isBypass: false };

  return { userId: null, isBypass: false };
}

type InsforgeServer = Awaited<ReturnType<typeof createInsforgeServer>>;

const NAME_MAX_LENGTH = 100;

/** Says why this person cannot make another app now, or null. */
async function findNewAppProblem(supabase: InsforgeServer, userId: string): Promise<string | null> {
  if (!(await checkAppWriteLimit(userId)).success) return TOO_MANY_CHANGES;

  const { count } = await supabase
    .from("apps")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  return (count ?? 0) >= APPS_PER_PERSON
    ? `You have reached the limit of ${APPS_PER_PERSON} apps. Please delete an app that you no longer need.`
    : null;
}

/** Reads the text of the editor. Throws when it is not JSON or not an object. */
function parseConfig(configStr: string): Record<string, unknown> {
  const config: unknown = JSON.parse(configStr);
  if (!isRecord(config)) throw new Error("The config of an app must be an object");
  return normalizeConfigFieldNames(config);
}

/** Refuses a config that is over a limit, before anything is written. */
async function refuseConfig(supabase: InsforgeServer, appId: string, userId: string, config: unknown) {
  if (!(await checkAppWriteLimit(userId)).success) return { error: TOO_MANY_CHANGES, status: 429 };
  if (!findConfigProblem(config)) return null;

  const { data: app } = await supabase
    .from("apps")
    .select("config")
    .eq("id", appId)
    .eq("user_id", userId)
    .maybeSingle();
  const error = findConfigProblem(config, app?.config);
  return error ? { error, status: 400 } : null;
}

export async function getUserApps() {
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) {
    return [
      {
        id: "mock-1",
        name: "Customer Success Portal",
        updated_at: new Date(Date.now() - 3600000).toISOString(), // 1 hour ago
        status: "Published",
        config: {
          app: "Customer Success Portal",
          pages: [
            {
              components: [
                {
                  type: "Header",
                  title: "Customer Success & Operations",
                  subtitle: "Active enterprise accounts, health scores, and critical churn alerts.",
                  size: "lg",
                },
                {
                  type: "Grid",
                  columns: 3,
                  gap: 4,
                  items: [
                    { type: "Statistic", label: "Net Retention", value: "114%", trend: "up", trendValue: "+3.2%" },
                    { type: "Statistic", label: "Accounts at Risk", value: "2", trend: "down", trendValue: "-1" },
                    { type: "Statistic", label: "Expansion ARR", value: "$42,800" },
                  ],
                },
                {
                  type: "DataTable",
                  entity: "accounts",
                  columns: [
                    { key: "company", label: "Account Name", type: "text" },
                    { key: "mrr", label: "ARR ($)", type: "number" },
                    { key: "health", label: "Health", type: "badge" },
                  ],
                  data: [
                    { id: "1", company: "Acme Logistics", mrr: 18200, health: "Good" },
                    { id: "2", company: "Vanguard Tech", mrr: 29500, health: "Review" },
                    { id: "3", company: "Helix Biotech", mrr: 12400, health: "Good" },
                  ],
                },
              ],
            },
          ],
        },
      },
      {
        id: "mock-2",
        name: "Global Fleet Logistics",
        updated_at: new Date(Date.now() - 86400000).toISOString(), // 1 day ago
        status: "Draft",
        config: {
          app: "Global Fleet Logistics",
          pages: [
            {
              components: [
                {
                  type: "Header",
                  title: "Fleet Operations Telemetry",
                  subtitle: "Real-time dispatch, route schedules, and equipment alerts.",
                  size: "lg",
                },
                {
                  type: "Grid",
                  columns: 3,
                  gap: 4,
                  items: [
                    {
                      type: "Card",
                      title: "Western Depot",
                      subtitle: "24 vehicles online · 0 critical alerts",
                      footer: [{ type: "ButtonAction", label: "Inspect depot", variant: "outline" }],
                    },
                    {
                      type: "Card",
                      title: "Eastern Corridor",
                      subtitle: "18 vehicles online · 1 scheduled repair",
                      footer: [{ type: "ButtonAction", label: "Inspect corridor", variant: "outline" }],
                    },
                    {
                      type: "Card",
                      title: "Central Hub",
                      subtitle: "42 vehicles online · nominal status",
                      footer: [{ type: "ButtonAction", label: "Inspect hub", variant: "outline" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ];
  }

  if (!userId) throw new Error("Unauthorized");

  const supabase = await createInsforgeServer();
  const { data, error } = await supabase
    .from("apps")
    .select("id, name, updated_at, published_config, config")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });

  if (error) {
    console.error("[getUserApps]", error);
    return [];
  }

  return data.map((app: Record<string, unknown>) => ({
    ...app,
    status: app.published_config ? "Published" : "Draft"
  }));
}

export async function createApp(prompt?: string) {
  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  const querySuffix = prompt ? `?prompt=${encodeURIComponent(prompt)}` : "";

  if (isBypass) {
    redirect(`/builder/mock-new-id${querySuffix}`);
  }

  // Gracefully bounce unauthenticated 'Create New App' clicks to the sandbox
  if (!userId) {
    redirect(`/builder/template-blank${querySuffix}`);
  }

  const problem = await findNewAppProblem(supabase, userId);
  if (problem) return { success: false, error: problem };

  const appName = prompt ? prompt.trim().slice(0, 36) : "Untitled App";

  const { data, error } = await supabase
    .from("apps")
    .insert({
      user_id: userId,
      name: appName,
      config: { app: appName, pages: [] },
    })
    .select("id")
    .single();

  if (error) {
    console.error("[createApp] failed:", error);
    throw new Error("Failed to create app");
  }

  redirect(`/builder/${data.id}${querySuffix}`);
}

export async function createAppFromTemplate(templateId: string) {
  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (!userId || isBypass) {
    redirect(`/builder/template-${templateId}`);
  }

  const problem = await findNewAppProblem(supabase, userId);
  if (problem) return { success: false, error: problem };

  // Determine template initial configuration
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let initialConfig: any = { "app": `New ${templateId} App`, "pages": [] };

  if (templateId === "directory") {
    initialConfig = {
      "app": "Employee Directory",
      "entities": { "employees": { "name": "string", "role": "string", "department": "string", "email": "string" } },
      "pages": [{
        "components": [
          { "type": "Header", "title": "Employee Directory", "subtitle": "Search and manage personnel globally.", "size": "lg" },
          {
            "type": "Grid", "columns": 3, "gap": 4, "items": [
              { "type": "Statistic", "label": "Total Employees", "value": "142", "trend": "up", "trendValue": "+12%" },
              { "type": "Statistic", "label": "Departments", "value": "8" },
              { "type": "Statistic", "label": "Open Roles", "value": "24", "trend": "up", "trendValue": "+4" }
            ]
          },
          {
            "type": "Card", "title": "Directory Database", "content": [
              { "type": "DataTable", "entity": "employees", "columns": ["name", "role", "department", "email"] }
            ]
          }
        ]
      }]
    };
  } else if (templateId === "crm") {
    initialConfig = {
      "app": "Analytics CRM",
      "entities": { "leads": { "company": "string", "contact": "string", "value": "number", "status": "string" } },
      "pages": [{
        "components": [
          { "type": "Header", "title": "Sales Analytics CRM", "subtitle": "Q3 Performance Metrics and Pipeline", "size": "lg" },
          {
            "type": "Grid", "columns": 4, "gap": 4, "items": [
              { "type": "Statistic", "label": "Total Pipeline", "value": "$1.2M", "trend": "up", "trendValue": "+18%" },
              { "type": "Statistic", "label": "Active Leads", "value": "84", "trend": "down", "trendValue": "-5%" },
              { "type": "Statistic", "label": "Conversion Rate", "value": "12.5%", "trend": "up", "trendValue": "+2.1%" },
              { "type": "Statistic", "label": "Closed Won", "value": "42 Deals" }
            ]
          },
          { "type": "Header", "title": "Recent Opportunities", "size": "md" },
          { "type": "DataTable", "entity": "leads", "columns": ["company", "contact", "value", "status"] }
        ]
      }]
    };
  }

  const { data, error } = await supabase
    .from("apps")
    .insert({
      user_id: userId,
      name: initialConfig.app || `New ${templateId} App`,
      config: initialConfig
    })
    .select("id")
    .single();

  if (error) {
    console.error("[createAppFromTemplate] failed:", error);
    throw new Error("Failed to create app from template");
  }

  // Trigger schema synchronization for template entities so tables are provisioned immediately
  if (initialConfig.entities) {
    const syncRes = await syncAppSchema(data.id, initialConfig.entities, userId);
    if (!syncRes.success) {
      console.warn("Schema Sync Warning in createAppFromTemplate:", syncRes.message);
    }
  }

  // Redirecting the user to the builder with a flag so the UI can seed the template
  redirect(`/builder/${data.id}?template=${templateId}`);
}

export async function saveAppConfig(appId: string, configStr: string) {
  if (isSandboxAppId(appId)) {
    return {
      success: false,
      error: "Sandbox demo and template applications cannot be modified in the database.",
      status: 400,
    };
  }

  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) {
    console.log("[ADMIN BYPASS] Mocking Save App Config for:", appId);
    let rawConfig = {};
    try {
      rawConfig = JSON.parse(configStr);
    } catch {
      /* ignore */
    }
    if ((rawConfig as Record<string, unknown>).entities) {
      await import("@/actions/schema").then((m) =>
        m.syncAppSchema(appId, (rawConfig as Record<string, unknown>).entities, userId),
      );
    }
    return { success: true };
  }

  if (!userId) throw new Error("Unauthorized");

  let rawConfig: any = {};
  try {
    rawConfig = parseConfig(configStr);
  } catch {
    return {
      success: false,
      error: "Invalid JSON configuration. Cannot save.",
    };
  }

  const refusal = await refuseConfig(supabase, appId, userId, rawConfig);
  if (refusal) return { success: false, ...refusal };

  // Save the configuration to the apps table
  const { data: updatedRows, error: saveError } = await supabase
    .from("apps")
    .update({ config: rawConfig, updated_at: new Date().toISOString() })
    .eq("id", appId)
    .eq("user_id", userId)
    .select("id");

  if (saveError) {
    console.error("[saveAppConfig] failed:", saveError);
    return {
      success: false,
      error: "Failed to save config. Please try again.",
    };
  }

  if (!updatedRows || updatedRows.length === 0) {
    return {
      success: false,
      error: "App not found or not owned by user",
      status: 404,
    };
  }

  // Trigger schema synchronization if entities exist
  if ((rawConfig as Record<string, unknown>).entities) {
    const syncRes = await syncAppSchema(
      appId,
      (rawConfig as Record<string, unknown>).entities,
      userId
    );
    if (!syncRes.success) {
      console.warn("Schema Sync Warning:", syncRes.message);
      return {
        success: false,
        error: syncRes.message,
      };
    }
  }

  return { success: true };
}

export async function publishAppConfig(appId: string, configStr: string) {
  if (isSandboxAppId(appId)) {
    return {
      success: false,
      error: "Sandbox demo and template applications cannot be published to the database.",
      status: 400,
    };
  }

  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) {
    if (userId === "dev-bypass-user" || !userId) {
      throw new Error("Unauthorized - You must sign in to publish an app.");
    }
    console.log("[ADMIN BYPASS] Mocking Publish App Config for:", appId);
    return { success: true };
  }

  if (!userId) throw new Error("Unauthorized");

  let rawConfig: any = {};
  try {
    rawConfig = parseConfig(configStr);
  } catch {
    return { success: false, error: "Invalid json format." };
  }

  const refusal = await refuseConfig(supabase, appId, userId, rawConfig);
  if (refusal) return { success: false, ...refusal };

  const { data: updatedRows, error } = await supabase
    .from("apps")
    .update({ published_config: rawConfig, config: rawConfig })
    .eq("id", appId)
    .eq("user_id", userId)
    .select("id, config");

  if (error) {
    console.error("[publishAppConfig] failed:", error);
    return { success: false, error: "Failed to publish app. Please try again." };
  }

  if (!updatedRows || updatedRows.length === 0) {
    return {
      success: false,
      error: "App not found or not owned by user",
      status: 404,
    };
  }

  // Trigger schema synchronization if entities exist (ensures tables exist if user publishes without saving first)
  const targetEntities =
    (rawConfig as Record<string, unknown>).entities ||
    (updatedRows[0]?.config as Record<string, unknown>)?.entities;

  if (targetEntities) {
    const syncRes = await syncAppSchema(appId, targetEntities, userId);
    if (!syncRes.success) {
      console.warn("Schema Sync Warning in publishAppConfig:", syncRes.message);
      return {
        success: false,
        error: syncRes.message,
      };
    }
  }

  return { success: true };
}

export async function deleteApp(appId: string) {
  if (isSandboxAppId(appId)) {
    const err = new Error("Sandbox demo and template applications cannot be deleted.");
    (err as unknown as { status: number }).status = 400;
    throw err;
  }

  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) return { success: true };
  if (!userId) throw new Error("Unauthorized");

  const { data: deletedRows, error } = await supabase
    .from("apps")
    .delete()
    .eq("id", appId)
    .eq("user_id", userId)
    .select("id");

  if (error) {
    throw new Error(`Failed to delete app: ${error.message}`);
  }

  if (!deletedRows || deletedRows.length === 0) {
    const err = new Error("App not found or not owned by user");
    (err as unknown as { status: number }).status = 404;
    throw err;
  }
  return { success: true };
}

export async function renameApp(appId: string, newName: string) {
  if (isSandboxAppId(appId)) {
    const err = new Error("Sandbox demo and template applications cannot be renamed.");
    (err as unknown as { status: number }).status = 400;
    throw err;
  }

  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) return { success: true };
  if (!userId) throw new Error("Unauthorized");

  if (!(await checkAppWriteLimit(userId)).success) throw new Error(TOO_MANY_CHANGES);

  const { data: updatedRows, error } = await supabase
    .from("apps")
    .update({ name: String(newName).trim().slice(0, NAME_MAX_LENGTH) })
    .eq("id", appId)
    .eq("user_id", userId)
    .select("id");

  if (error) {
    console.error("[renameApp] failed:", error);
    throw new Error("Failed to rename app");
  }

  if (!updatedRows || updatedRows.length === 0) {
    const err = new Error("App not found or not owned by user");
    (err as unknown as { status: number }).status = 404;
    throw err;
  }
  return { success: true };
}

export async function getAppConfig(appId: string) {
  if (isSandboxAppId(appId)) return null;

  const supabase = await createInsforgeServer();
  const { userId, isBypass } = await getAuthOrBypass();

  if (isBypass) return null;
  if (!userId) return null;

  const { data, error } = await supabase
    .from("apps")
    .select("config")
    .eq("id", appId)
    .eq("user_id", userId)
    .single();

  if (error || !data) return null;
  return data.config;
}
