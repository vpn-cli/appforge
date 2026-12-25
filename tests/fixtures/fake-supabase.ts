type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null; count?: number | null };

/** A small Supabase in memory: only the calls that the server code uses. */
export class FakeSupabase {
  tables: Record<string, Row[]>;
  /** Entity names that asked for a table. */
  ddl: string[] = [];
  /** Column lists that were read, by table. */
  selects: Array<{ table: string; columns: string }> = [];
  /** An error that the next query on this table answers with. */
  errors: Record<string, { code?: string; message: string }> = {};
  private nextId = 1;

  constructor(tables: Record<string, Row[]> = {}) {
    this.tables = tables;
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  async rpc(name: string, args: { entity_name: string }): Promise<Result> {
    this.ddl.push(args.entity_name);
    return { data: null, error: this.errors[name] ?? null };
  }

  newId() {
    return `00000000-0000-4000-8000-${String(this.nextId++).padStart(12, "0")}`;
  }
}

class FakeQuery implements PromiseLike<Result> {
  private action: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private values: Row[] = [];
  private filters: Array<(row: Row) => boolean> = [];
  private columns = "*";
  private one = false;
  private headOnly = false;
  private max = Infinity;

  constructor(
    private db: FakeSupabase,
    private table: string
  ) {}

  select(columns = "*", options?: { count?: string; head?: boolean }) {
    this.columns = columns;
    this.headOnly = Boolean(options?.head);
    if (this.action === "select") this.db.selects.push({ table: this.table, columns });
    return this;
  }
  insert(values: Row | Row[]) {
    return this.write("insert", values);
  }
  update(values: Row) {
    return this.write("update", values);
  }
  upsert(values: Row | Row[]) {
    return this.write("upsert", values);
  }
  delete() {
    return this.write("delete", []);
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  order() {
    return this;
  }
  limit(max: number) {
    this.max = max;
    return this;
  }
  single() {
    this.one = true;
    return this;
  }
  maybeSingle() {
    this.one = true;
    return this;
  }

  then<A, B>(onDone?: ((value: Result) => A | PromiseLike<A>) | null, onError?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(onDone, onError);
  }

  private write(action: "insert" | "update" | "delete" | "upsert", values: Row | Row[]) {
    this.action = action;
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }

  private run(): Result {
    const error = this.db.errors[this.table];
    if (error) return { data: null, error, count: null };

    const rows = (this.db.tables[this.table] ??= []);
    let found = rows.filter((row) => this.filters.every((matches) => matches(row)));
    if (this.action === "insert" || this.action === "upsert") {
      found = this.values.map((value) => ({ id: this.db.newId(), ...structuredClone(value) }));
      rows.push(...found);
    } else if (this.action === "update") {
      found.forEach((row) => Object.assign(row, structuredClone(this.values[0])));
    } else if (this.action === "delete") {
      this.db.tables[this.table] = rows.filter((row) => !found.includes(row));
    }

    if (this.headOnly) return { data: null, error: null, count: found.length };
    const wanted = this.columns === "*" ? null : this.columns.split(",").map((column) => column.trim());
    const data = found
      .slice(0, this.max)
      .map((row) => structuredClone(wanted ? Object.fromEntries(wanted.map((column) => [column, row[column]])) : row));
    if (!this.one) return { data, error: null, count: found.length };
    if (data.length === 0) return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
    return { data: data[0], error: null };
  }
}
