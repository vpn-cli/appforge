import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Status-only database check used by keep-alive workflows.
// Performs a real read against the apps table via PostgREST using the
// service-role key. Returns ok only when that read succeeds (HTTP 200);
// anything else returns 503 so failures stay visible. No row data leaves
// this route. No RLS or grant changes: the service-role key bypasses RLS
// by design.
export async function GET() {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_INSFORGE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json({ ok: false, error: "Missing config" }, { status: 503 });
    }

    const res = await fetch(`${supabaseUrl}/rest/v1/apps?select=id&limit=1`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return NextResponse.json({ ok: false }, { status: 503 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
