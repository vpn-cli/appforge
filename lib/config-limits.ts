/**
 * Highest numbers for one app. A template has about 2,000 characters, 8 components, 2 levels and
 * 2 entities, and the largest page Copilot can edit has 16,000 characters.
 */
export const CONFIG_LIMITS = {
  /** Characters of the config as compact JSON. */
  chars: 250_000,
  components: 500,
  depth: 10,
  entities: 25,
  /** Fields of one entity, without id and created_at. */
  fields: 50,
} as const;

/** Highest number of apps for one person. */
export const APPS_PER_PERSON = 100;

type Measures = Record<keyof typeof CONFIG_LIMITS, number>;

const PROBLEMS: Record<keyof typeof CONFIG_LIMITS, (limit: string) => string> = {
  chars: (limit) => `This app is too large. The limit is ${limit} characters.`,
  components: (limit) => `This app has too many components. The limit is ${limit}.`,
  depth: (limit) => `The components are nested too deeply. The limit is ${limit} levels.`,
  entities: (limit) => `This app has too many entities. The limit is ${limit}.`,
  fields: (limit) => `One entity has too many fields. The limit is ${limit}.`,
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countFields(entity: unknown): number {
  if (!isRecord(entity)) return 0;
  return Object.keys(entity).filter((field) => field !== "id" && field !== "created_at").length;
}

/**
 * Every entry of these component lists and of the lists inside them, with its level. It keeps a
 * list of what is left instead of calling itself, so very deep nesting cannot fill the call stack.
 */
export function* walkComponents(lists: unknown[]): Generator<{ node: unknown; level: number }> {
  const open = lists.map((list) => ({ list, level: 1 }));
  for (let next = open.pop(); next; next = open.pop()) {
    if (!Array.isArray(next.list)) continue;
    for (const node of next.list) {
      yield { node, level: next.level };
      if (!isRecord(node)) continue;
      for (const list of [node.items, node.content, node.footer]) open.push({ list, level: next.level + 1 });
    }
  }
}

function measureConfig(config: unknown): Measures {
  const app = isRecord(config) ? config : {};
  const entities = isRecord(app.entities) ? Object.values(app.entities) : [];

  const pages = Array.isArray(app.pages) ? app.pages : [];

  let components = 0;
  let depth = 0;
  for (const { level } of walkComponents(pages.map((page) => (isRecord(page) ? page.components : null)))) {
    components++;
    depth = Math.max(depth, level);
  }

  return {
    chars: (JSON.stringify(config) ?? "").length,
    components,
    depth,
    entities: entities.length,
    fields: Math.max(0, ...entities.map(countFields)),
  };
}

/**
 * Says what is over a limit, or null. `stored` is the config before the change: an app that was
 * already over a limit may still be edited and saved, as long as it does not grow.
 */
export function findConfigProblem(config: unknown, stored?: unknown): string | null {
  const now = measureConfig(config);
  const before = stored === undefined ? null : measureConfig(stored);
  for (const key of Object.keys(CONFIG_LIMITS) as Array<keyof typeof CONFIG_LIMITS>) {
    const limit = Math.max(CONFIG_LIMITS[key], before?.[key] ?? 0);
    if (now[key] > limit) return PROBLEMS[key](CONFIG_LIMITS[key].toLocaleString("en-US"));
  }
  return null;
}
