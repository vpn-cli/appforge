import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

import {
  rateLimit,
  checkGuestCopilotLimit,
  checkSiteCopilotLimit,
  checkUserCopilotLimit,
  resolveClientIp,
  type LimitResult,
} from "@/lib/rate-limit";
import { createGroq } from "@ai-sdk/groq";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { Redis } from "@upstash/redis";
import { createCopilotStream, CopilotProvider } from "@/lib/copilot-pipeline";
import { COPILOT_SYSTEM_PROMPT } from "@/lib/copilot-prompt";
import {
  buildCopilotCacheKey,
  buildCopilotUserPrompt,
  getMaxOutputTokens,
  parseCopilotRequest,
} from "@/lib/copilot-context";

const redisClient =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      })
    : null;

/** gemini-2.5-flash counts its thinking as answer, so it needs this much more room than Groq. */
const GEMINI_THINKING_TOKENS = 8192;

function refuse(body: { error: string; code?: string; reason?: string }, quota: LimitResult) {
  return NextResponse.json(body, {
    status: 429,
    headers: {
      "X-RateLimit-Limit": quota.limit.toString(),
      "X-RateLimit-Remaining": quota.remaining.toString(),
      "X-RateLimit-Reset": quota.reset.toString(),
    },
  });
}

/** Counts one AI request. Returns the refusal once a guest, a person or the whole site has used the day. */
async function takeFromQuota(userId: string | null, clientIp: string): Promise<NextResponse | null> {
  if (userId) {
    const userQuota = await checkUserCopilotLimit(userId);
    if (!userQuota.success) {
      return refuse(
        {
          error: "You have reached today's limit for Copilot. Please try again tomorrow.",
          code: "DAILY_LIMIT",
          reason: "user_daily_limit",
        },
        userQuota
      );
    }
  } else {
    // Logged-out users: per-IP limits + a cap for all guests, to prevent LLM quota draining
    const guestQuota = await checkGuestCopilotLimit(clientIp);
    if (!guestQuota.success) {
      return refuse(
        {
          error: "Please sign in to keep generating with Copilot.",
          code: "AUTH_REQUIRED",
          reason: guestQuota.reason,
        },
        guestQuota
      );
    }
  }

  const siteQuota = await checkSiteCopilotLimit();
  if (siteQuota.success) return null;
  return refuse(
    {
      error: "Copilot has reached its limit for today. Please try again tomorrow.",
      code: "DAILY_LIMIT",
      reason: "site_daily_cap",
    },
    siteQuota
  );
}

export async function POST(req: Request) {
  try {
    // 1. Resolve Client Origin strictly via x-real-ip only. If absent, map to shared "unknown" bucket.
    // Never trust client-controlled headers like x-forwarded-for or cf-connecting-ip.
    const clientIp = resolveClientIp(req);

    // 2. Resolve Authenticated User
    let userId: string | null = null;
    try {
      const authRes = await auth();
      userId = authRes?.userId ?? null;
    } catch {
      userId = null;
    }

    // 3. Check the body before anything is counted
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = parseCopilotRequest(body);
    if (parsed.error !== undefined) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    // Current page (if any) lets follow-up prompts edit the page instead of replacing it
    const { prompt, currentComponents } = parsed;
    const modelPrompt = buildCopilotUserPrompt(prompt, currentComponents);

    // 4. Limit for one minute (per user or per IP), also for answers from the cache
    const pace = await rateLimit.limit(userId ? `user:${userId}` : `guest_ip:${clientIp}`);
    if (!pace.success) {
      return refuse(
        { error: "Too many AI generation requests. Please slow down and try again shortly." },
        pace
      );
    }

    // --- Normalized Upstash Cache Lookup ---
    const normalizedKey = buildCopilotCacheKey(prompt, currentComponents);

    if (redisClient) {
      try {
        const cachedResponse = await redisClient.get(normalizedKey);
        if (cachedResponse) {
          console.log("[Copilot Cache] HIT");
          const stream = new ReadableStream({
            start(controller) {
              const textOutput =
                typeof cachedResponse === "string"
                  ? cachedResponse
                  : JSON.stringify(cachedResponse);
              controller.enqueue(new TextEncoder().encode(textOutput));
              controller.close();
            },
          });
          return new Response(stream, {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      } catch (err) {
        console.error("[Copilot Cache Error] Failed to read from Redis:", err);
      }
    }

    // 5. From here on the request goes to the AI, so it counts for the day
    const refusal = await takeFromQuota(userId, clientIp);
    if (refusal) return refusal;

    // 6. Build Provider List: Groq as Primary, Gemini as Fallback
    const providers: CopilotProvider[] = [];
    const maxOutputTokens = getMaxOutputTokens(currentComponents);

    // Primary: Groq LPU
    const rawGroqKey = process.env.GROQ_API_KEY || "";
    const cleanGroqKey = rawGroqKey.trim().replace(/^["']|["']$/g, "");
    if (cleanGroqKey) {
      const groqProvider = createGroq({ apiKey: cleanGroqKey });
      const groqModelName = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
      providers.push({
        name: `Groq (${groqModelName})`,
        model: groqProvider(groqModelName),
        maxOutputTokens,
      });
    }

    // Fallback: Gemini Providers
    const geminiKeys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
    ]
      .map((k) => (k || "").trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);

    for (let i = 0; i < geminiKeys.length; i++) {
      const googleProvider = createGoogleGenerativeAI({ apiKey: geminiKeys[i] });
      providers.push({
        name: `Gemini (gemini-2.5-flash key ${i + 1})`,
        model: googleProvider("gemini-2.5-flash"),
        maxOutputTokens: maxOutputTokens + GEMINI_THINKING_TOKENS,
      });
    }

    if (providers.length === 0) {
      return NextResponse.json({ error: "No AI API Keys are configured." }, { status: 500 });
    }

    // 7. Execute Multi-Provider Pipeline (Groq Primary -> Gemini Fallback; Failover ONLY before first chunk)
    const stream = createCopilotStream({
      prompt: modelPrompt,
      cacheKey: normalizedKey,
      providers,
      systemPrompt: COPILOT_SYSTEM_PROMPT,
      temperature: 0.1,
      onCacheSet: async (key, val) => {
        if (redisClient) {
          // 7-day TTL (604,800 seconds)
          await redisClient.set(key, val, { ex: 604800 }).catch(console.error);
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error: unknown) {
    console.error("[Copilot API Error]", error);
    return NextResponse.json({ error: "Copilot could not answer. Please try again." }, { status: 500 });
  }
}
