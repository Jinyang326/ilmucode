import { NextResponse } from "next/server";

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { syncAll } from "@/lib/ingest/syncAll";

// a sync can run the ILMU extraction over several conversations
export const maxDuration = 300;

/**
 * POST /api/sync — signed-in creators only. Runs syncAll over her active
 * connections, at most once per 60 s per connection (last_synced_at).
 * Returns per-provider counts and error messages only, never chat text.
 */
export async function POST() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to sync." }, { status: 401 });
  }

  try {
    const db = supabaseAdmin();
    const { data: connections } = await db
      .from("connections")
      .select("id, user_id, provider, display_name, external_account_id, token_encrypted, sync_cursor, last_synced_at")
      .eq("user_id", userId)
      .eq("status", "active");
    const results = await syncAll(db, connections ?? []);
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
