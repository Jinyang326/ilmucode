import { NextRequest, NextResponse } from "next/server";

import { supabaseAdmin } from "@/lib/supabase";
import { syncAll, type ConnectionRow } from "@/lib/ingest/syncAll";

// the cron sync can run the ILMU extraction over every connection
export const maxDuration = 300;

/**
 * GET /api/cron/sync — requires Authorization: Bearer ${CRON_SECRET}
 * (401 otherwise). Runs syncAll for every active connection of every user;
 * per-provider counts and errors only, no chat text, no user ids.
 */
export async function GET(req: NextRequest) {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 500 });
  }
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const db = supabaseAdmin();
    const { data: connections, error } = await db
      .from("connections")
      .select("id, user_id, provider, display_name, external_account_id, token_encrypted, sync_cursor, last_synced_at")
      .eq("status", "active");
    if (error) throw new Error(error.message);
    const results = await syncAll(db, (connections ?? []) as ConnectionRow[]);
    const ok = results.filter((r) => r.ok).length;
    return NextResponse.json({
      connections: results.length,
      ok,
      failed: results.length - ok,
      results: results.map((r) => ({ provider: r.provider, ok: r.ok, error: r.error ?? null })),
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
