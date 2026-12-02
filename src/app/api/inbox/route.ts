import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/**
 * GET /api/inbox — signed-in creators only (401 otherwise). Everything the
 * inbox view needs, without any message text or token:
 * - her connections (provider, display name, status, last synced)
 * - pending conversations (peer name/handle, follow flags, last message time)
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
        .select("id, peer_name, peer_handle, peer_follows, follows_peer, last_message_at, consent")
        .eq("user_id", userId)
        .eq("consent", "pending")
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(30),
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

    return NextResponse.json({
      connections: connections.data ?? [],
      pending: conversations.data ?? [],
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
