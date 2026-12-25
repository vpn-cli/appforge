import { isRecord, walkComponents } from "@/lib/config-limits";

/** Same clean-up as in lib/app-access.ts, so "UserTasks" finds the entity "usertasks". */
function cleanEntityName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase();
}

function hasOwnRows(table: Record<string, unknown>): boolean {
  return [table.rows, table.data].some((rows) => Array.isArray(rows) && rows.length > 0);
}

/** The keys that one DataTable reads from a row (see getCellValue and the avatar in DataTable.tsx). */
function getColumnKeys(columns: unknown[]): string[] {
  return columns.flatMap((column) => {
    if (typeof column === "string") {
      const key = column.toLowerCase();
      return key === "workflow" || /avatar|user/.test(key) ? [key, "icon"] : [key];
    }
    if (!isRecord(column) || typeof column.key !== "string") return [];
    const key = column.key.toLowerCase();
    return column.type === "avatar" ? [key, "icon"] : [key];
  });
}

/**
 * Which columns of an entity the published page shows to everyone, so the data route can give out
 * these and no others. A DataTable without columns shows them all. Null: no table asks for it.
 */
export function getPublicColumns(publishedConfig: unknown, entity: string): Set<string> | "all" | null {
  // app/apps/[appId]/page.tsx draws the first page only
  const page = isRecord(publishedConfig) && Array.isArray(publishedConfig.pages) ? publishedConfig.pages[0] : null;
  if (!isRecord(page)) return null;

  let shown: Set<string> | null = null;
  for (const { node } of walkComponents([page.components])) {
    if (!isRecord(node) || node.type !== "DataTable" || typeof node.entity !== "string") continue;
    if (cleanEntityName(node.entity) !== entity || hasOwnRows(node)) continue;

    const columns = Array.isArray(node.columns) ? node.columns : [];
    if (columns.length === 0 && node.entity !== "workflows") return "all";
    shown ??= new Set();
    // DataTable has its own columns for "workflows"
    for (const key of getColumnKeys(columns.length > 0 ? columns : ["workflow", "trigger", "status"])) shown.add(key);
  }
  return shown;
}
