import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Highest numbers for the rows of one table. A page shows the first 100 rows and the data route
 * gives at most 1,000. A usual row has a few hundred characters.
 */
export const ROW_LIMITS = { perTable: 2000, chars: 10_000 } as const;

type Row = Record<string, unknown>;

const TOO_LARGE = `This row is too large. The limit is ${ROW_LIMITS.chars.toLocaleString("en-US")} characters.`;

function countChars(row: Row): number {
  return JSON.stringify(row).length;
}

/** Says why these rows cannot be added, or null. */
export async function findInsertProblem(db: SupabaseClient, table: string, data: Row | Row[]): Promise<string | null> {
  const rows = Array.isArray(data) ? data : [data];
  if (rows.some((row) => countChars(row) > ROW_LIMITS.chars)) return TOO_LARGE;

  const { count } = await db.from(table).select("id", { count: "exact", head: true });
  return (count ?? 0) + rows.length > ROW_LIMITS.perTable
    ? `This table is full. The limit is ${ROW_LIMITS.perTable.toLocaleString("en-US")} rows.`
    : null;
}

/** Says why this change is too large, or null. A row that was already too large may keep its size. */
export async function findUpdateProblem(db: SupabaseClient, table: string, id: string, fields: Row): Promise<string | null> {
  if (countChars(fields) <= ROW_LIMITS.chars) return null;

  const { data } = await db.from(table).select("*").eq("id", id).maybeSingle();
  const stored = Object.fromEntries(Object.keys(fields).map((column) => [column, data?.[column]]));
  return countChars(fields) > countChars(stored) ? TOO_LARGE : null;
}
