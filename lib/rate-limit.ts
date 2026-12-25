import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
export class RateLimitError extends Error {
  constructor(message = "Rate limit exceeded") {
    super(message);
    this.name = "RateLimitError";
  }
}

export const PUBLIC_READ_RATE_LIMIT_MAX = 120;
export const PUBLIC_READ_RATE_LIMIT_WINDOW_SECONDS = 60;
export const PUBLIC_READ_RATE_LIMIT_WINDOW_MS = PUBLIC_READ_RATE_LIMIT_WINDOW_SECONDS * 1000;

export const DEFAULT_GUEST_COPILOT_IP_LIMIT = 5;
export const DEFAULT_GUEST_COPILOT_IP_WINDOW_SECONDS = 3600;
export const DEFAULT_GUEST_COPILOT_IP_DAILY_LIMIT = 10;
export const DEFAULT_GUEST_COPILOT_DAILY_CAP = 25;
// Someone who builds a page asks 10 to 40 times on a busy day. Cached answers do not count.
export const DEFAULT_USER_COPILOT_DAILY_LIMIT = 100;
// All people together, guests included: the most the AI keys can be asked in one day.
export const DEFAULT_SITE_COPILOT_DAILY_CAP = 500;

// Saves, publishes, new apps and new names of one person. A save with tables counts as two.
export const APP_WRITES_PER_MINUTE = 60;
// An app needs 1 to 10 tables.
export const NEW_TABLES_DAILY_LIMIT = 100;

// Rows that one person adds, changes or deletes. A page only reads; rows come in through the data route.
export const ROW_WRITES_PER_MINUTE = 120;
export const ROW_WRITES_DAILY_LIMIT = 5000;

/** Reads a limit from the settings. A missing or unreadable value means the default. */
function readLimit(value: string | undefined, fallback: number): number {
  const parsed = value ? parseInt(value, 10) : NaN;
  return Number.isNaN(parsed) ? fallback : parsed;
}

function getGuestCopilotLimits(): { ipLimit: number; ipDailyLimit: number; dailyCap: number } {
  return {
    ipLimit: readLimit(process.env.GUEST_COPILOT_IP_LIMIT, DEFAULT_GUEST_COPILOT_IP_LIMIT),
    ipDailyLimit: readLimit(process.env.GUEST_COPILOT_IP_DAILY_LIMIT, DEFAULT_GUEST_COPILOT_IP_DAILY_LIMIT),
    dailyCap: readLimit(process.env.GUEST_COPILOT_DAILY_CAP, DEFAULT_GUEST_COPILOT_DAILY_CAP),
  };
}

// Determine if we have Upstash Redis access wired seamlessly via environment boundaries
const hasUpstashKeys = !!process.env.UPSTASH_REDIS_REST_URL && !!process.env.UPSTASH_REDIS_REST_TOKEN;

if (!hasUpstashKeys && process.env.NODE_ENV === "production") {
  console.warn(
    "[RateLimit Warning] UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN is not configured in production. " +
    "The in-memory rate limiter does not persist state across serverless function instances."
  );
}

/**
 * Resolves the client IP strictly via `x-real-ip` (set by trusted Edge/ingress proxy).
 * Never trusts client-controlled headers like `x-forwarded-for` or `cf-connecting-ip`.
 * If absent, returns the shared fallback bucket "unknown".
 */
export function resolveClientIp(req: Request): string {
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

let redis: Redis | null = null;
let ratelimit: Ratelimit | null = null;
let publicReadRatelimit: Ratelimit | null = null;
let guestIpRatelimit: Ratelimit | null = null;
let guestIpDailyRatelimit: Ratelimit | null = null;
let guestDailyRatelimit: Ratelimit | null = null;

if (hasUpstashKeys) {
  // Leverage the actual global edge sliding window using `@upstash/redis` from the Upstash SKILLS context lookup
  redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL!,
    token: process.env.UPSTASH_REDIS_REST_TOKEN!,
  });
  
  ratelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, "60 s"),
  });

  publicReadRatelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(
      PUBLIC_READ_RATE_LIMIT_MAX,
      `${PUBLIC_READ_RATE_LIMIT_WINDOW_SECONDS} s`
    ),
    prefix: "appforge:public_read",
  });

  const { ipLimit, ipDailyLimit, dailyCap } = getGuestCopilotLimits();

  guestIpRatelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(ipLimit, `${DEFAULT_GUEST_COPILOT_IP_WINDOW_SECONDS} s`),
    prefix: "appforge:guest_copilot_ip",
  });

  guestIpDailyRatelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.fixedWindow(ipDailyLimit, "86400 s"),
    prefix: "appforge:guest_copilot_ip_daily",
  });

  guestDailyRatelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.fixedWindow(dailyCap, "86400 s"),
    prefix: "appforge:guest_copilot_daily",
  });
}

// Fallback: Mock token bucket rate limiters for local IDE development and unit tests
const ipMap = new Map<string, { count: number; resetTime: number }>();
const publicReadIpMap = new Map<string, { count: number; resetTime: number }>();
const guestIpMap = new Map<string, { count: number; resetTime: number }>();
const guestIpDailyMap = new Map<string, { count: number; resetTime: number }>();
const guestDailyMap = new Map<string, { count: number; resetTime: number }>();

function limitInMemory(
  store: Map<string, { count: number; resetTime: number }>,
  key: string,
  maxRequests: number,
  windowMs: number,
  cost: number = 1
) {
  const now = Date.now();
  let record = store.get(key);

  if (!record || now > record.resetTime) {
    record = { count: 0, resetTime: now + windowMs };
  }

  record.count += cost;
  store.set(key, record);

  const success = record.count <= maxRequests;
  return {
    success,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - record.count),
    reset: record.resetTime,
  };
}

export const rateLimit = {
  limit: async (ip: string, maxRequests: number = 20, windowMs: number = 60000) => {
    // Route 1: Official Vercel Edge implementation
    if (ratelimit) {
      return await ratelimit.limit(ip);
    }

    // Route 2: Local Memory Fallback execution
    return limitInMemory(ipMap, ip, maxRequests, windowMs);
  }
};

export const publicReadRateLimit = {
  limit: async (
    ip: string,
    maxRequests: number = PUBLIC_READ_RATE_LIMIT_MAX,
    windowMs: number = PUBLIC_READ_RATE_LIMIT_WINDOW_MS
  ) => {
    if (publicReadRatelimit) {
      return await publicReadRatelimit.limit(ip);
    }

    return limitInMemory(publicReadIpMap, ip, maxRequests, windowMs);
  }
};

export type LimitResult = { success: boolean; limit: number; remaining: number; reset: number };

/**
 * A counter with a fixed window: in Upstash when it is set up, else in memory. The memory of this
 * server also counts while Upstash fails, so nobody loses work because of it.
 */
function createLimiter(prefix: string, seconds: number, getMax: () => number) {
  const store = new Map<string, { count: number; resetTime: number }>();
  const upstash = redis
    ? new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(getMax(), `${seconds} s`), prefix })
    : null;

  return async (key: string, cost: number = 1): Promise<LimitResult> => {
    if (upstash) {
      try {
        return await upstash.limit(key, { rate: cost });
      } catch (error) {
        console.error(`[Rate limit] Upstash failed for ${prefix}, this server counts alone:`, error);
      }
    }
    return limitInMemory(store, key, getMax(), seconds * 1000, cost);
  };
}

const DAY_SECONDS = 86400;
const today = () => new Date().toISOString().slice(0, 10);

const userCopilotDaily = createLimiter("appforge:user_copilot_daily", DAY_SECONDS, () =>
  readLimit(process.env.USER_COPILOT_DAILY_LIMIT, DEFAULT_USER_COPILOT_DAILY_LIMIT)
);
const siteCopilotDaily = createLimiter("appforge:site_copilot_daily", DAY_SECONDS, () =>
  readLimit(process.env.SITE_COPILOT_DAILY_CAP, DEFAULT_SITE_COPILOT_DAILY_CAP)
);

/** Counts one AI request of a signed-in person for today. */
export async function checkUserCopilotLimit(userId: string): Promise<LimitResult> {
  return userCopilotDaily(`${userId}:${today()}`);
}

/** Counts one AI request for the whole site. Ask it last, so refused requests never use up the day of others. */
export async function checkSiteCopilotLimit(): Promise<LimitResult> {
  return siteCopilotDaily(`global:${today()}`);
}

const appWrites = createLimiter("appforge:app_writes", 60, () => APP_WRITES_PER_MINUTE);
const newTablesDaily = createLimiter("appforge:new_tables_daily", DAY_SECONDS, () => NEW_TABLES_DAILY_LIMIT);

const rowWrites = createLimiter("appforge:row_writes", 60, () => ROW_WRITES_PER_MINUTE);
const rowWritesDaily = createLimiter("appforge:row_writes_daily", DAY_SECONDS, () => ROW_WRITES_DAILY_LIMIT);

/** Counts one change to the rows of a person, for this minute and for today. */
export async function checkRowWriteLimit(userId: string): Promise<LimitResult> {
  const pace = await rowWrites(userId);
  return pace.success ? rowWritesDaily(`${userId}:${today()}`) : pace;
}

export const TOO_MANY_CHANGES = "Too many changes in a short time. Please wait a minute and try again.";

/** Counts one change to the apps of a person. */
export async function checkAppWriteLimit(userId: string): Promise<LimitResult> {
  return appWrites(userId);
}

/** Counts the tables that a person adds today. */
export async function checkNewTablesLimit(userId: string, tables: number): Promise<LimitResult> {
  return newTablesDaily(`${userId}:${today()}`, tables);
}

export type GuestLimitResult = {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
  reason?: "ip_limit" | "ip_daily_limit" | "global_daily_cap";
};

export async function checkGuestCopilotLimit(ip: string): Promise<GuestLimitResult> {
  const { ipLimit, ipDailyLimit, dailyCap } = getGuestCopilotLimits();
  const day = new Date().toISOString().slice(0, 10);

  // 1. Check Per-IP Limit (x-real-ip). Both IP limits come before the global cap, so requests
  // refused for one IP never count against the day that all guests share.
  let ipRes: { success: boolean; limit: number; remaining: number; reset: number };
  if (guestIpRatelimit) {
    ipRes = await guestIpRatelimit.limit(ip);
  } else {
    ipRes = limitInMemory(guestIpMap, ip, ipLimit, DEFAULT_GUEST_COPILOT_IP_WINDOW_SECONDS * 1000);
  }

  if (!ipRes.success) {
    return {
      success: false,
      limit: ipLimit,
      remaining: 0,
      reset: ipRes.reset,
      reason: "ip_limit",
    };
  }

  // 2. Check Per-IP Daily Limit. Without it, one IP that stays under the hourly limit
  // could still use up the global cap within a few hours.
  const ipDayKey = `${ip}:${day}`;
  let ipDailyRes: { success: boolean; limit: number; remaining: number; reset: number };
  if (guestIpDailyRatelimit) {
    ipDailyRes = await guestIpDailyRatelimit.limit(ipDayKey);
  } else {
    ipDailyRes = limitInMemory(guestIpDailyMap, ipDayKey, ipDailyLimit, 86400000);
  }

  if (!ipDailyRes.success) {
    return {
      success: false,
      limit: ipDailyLimit,
      remaining: 0,
      reset: ipDailyRes.reset,
      reason: "ip_daily_limit",
    };
  }

  // 3. Check Global Daily Cap across all logged-out users
  const dayKey = `global:${day}`;
  let dailyRes: { success: boolean; limit: number; remaining: number; reset: number };
  if (guestDailyRatelimit) {
    dailyRes = await guestDailyRatelimit.limit(dayKey);
  } else {
    dailyRes = limitInMemory(guestDailyMap, dayKey, dailyCap, 86400000);
  }

  if (!dailyRes.success) {
    return {
      success: false,
      limit: dailyCap,
      remaining: 0,
      reset: dailyRes.reset,
      reason: "global_daily_cap",
    };
  }

  return {
    success: true,
    limit: ipLimit,
    remaining: ipRes.remaining,
    reset: ipRes.reset,
  };
}

export function resetGuestCopilotLimitsForTesting() {
  guestDailyMap.clear();
  guestIpMap.clear();
  guestIpDailyMap.clear();
}
