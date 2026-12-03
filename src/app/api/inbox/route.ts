import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/**
 * GET /api/inbox — signed-in creators only (401 otherwise). Everything the
 * inbox view needs, without any message text or token:
 * - her connections (provider, display name, status, last synced)
 * - pending conversations (peer name/handle, follow flags, last message time,
 *   and the app it came from),
 *   strangers first: people who don't follow each other, then one-way or
 *   unknown, then mutual follows; newest first within each group
 * - unassigned inbox items (kind, created time, first 120 chars of masked text)
 * - her deals (id, client name) for the assign picker
 */
export async function GET() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to see your inbox." }, { status: 401 });
  }

  try {
    const db = supabaseAdmin();
    const [connections, conversations, items, deals] = await Promise.all([
      db
        .from("connections")
        .select("id, provider, display_name, status, last_synced_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: true }),
      db
        .from("conversations")
        .select(
          "id, connection_id, peer_name, peer_handle, peer_follows, follows_peer, last_message_at, consent"
        )
        .eq("user_id", userId)
        .eq("consent", "pending")
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(50),
      db
        .from("inbox_items")
        .select("id, kind, masked_text, created_at")
        .eq("user_id", userId)
        .is("assigned_deal_id", null)
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("deals")
        .select("id, client_name")
        .eq("owner_id", userId)
        .eq("is_demo", false)
        .order("created_at", { ascending: false }),
    ]);

    // surface a failed read instead of an empty inbox
    for (const r of [connections, conversations, items, deals]) {
      if (r.error) throw new Error(r.error.message);
    }
    const providerOf = new Map((connections.data ?? []).map((c) => [c.id as string, c.provider as string]));
    const pending = (conversations.data ?? [])
      .map((c) => ({ ...c, provider: providerOf.get(c.connection_id as string) ?? null }))
      .sort((a, b) => strangerRank(a) - strangerRank(b) || timeOf(b) - timeOf(a))
      .slice(0, 30);

    return NextResponse.json({
      connections: connections.data ?? [],
      pending,
      items: (items.data ?? []).map((i) => ({
        id: i.id,
        kind: i.kind,
        preview: i.masked_text.slice(0, 120),
        createdAt: i.created_at,
      })),
      deals: deals.data ?? [],
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** 0: neither follows the other (a stranger), 1: one-way or unknown, 2: mutual. */
function strangerRank(c: { peer_follows: boolean | null; follows_peer: boolean | null }): number {
  if (c.peer_follows === false && c.follows_peer === false) return 0;
  if (c.peer_follows === true && c.follows_peer === true) return 2;
  return 1;
}

function timeOf(c: { last_message_at: string | null }): number {
  return c.last_message_at ? new Date(c.last_message_at).getTime() : 0;
}
