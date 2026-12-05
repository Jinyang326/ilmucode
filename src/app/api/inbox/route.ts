import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { brandScore, type BrandInput } from "@/lib/brandSignals";
import { groupNotes, type GroupableItem } from "@/lib/wechatGroups";

/**
 * GET /api/inbox — signed-in creators only (401 otherwise). Everything the
 * inbox view needs, without any message text or token:
 * - her connections (provider, display name, status, last synced)
 * - pending conversations (peer name/handle, follow flags, last message time,
 *   the app it came from, and a brand read: score, likely, reasons),
 *   likely brands first (highest score), then strangers (people who don't
 *   follow each other) before one-way/unknown before mutual follows, newest
 *   first within each
 * - unassigned inbox items, one card per WeChat sender (item ids, count,
 *   the newest previews; see wechatGroups.ts)
 * - her deals (id, client name) for the assign picker
 */
export async function GET() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to see your inbox." }, { status: 401 });
  }

  try {
    const db = supabaseAdmin();
    await expireStalePending(db, userId);
    const [connections, conversations, items, deals] = await Promise.all([
      db
        .from("connections")
        .select("id, provider, display_name, status, last_synced_at, external_account_id")
        .eq("user_id", userId)
        .order("created_at", { ascending: true }),
      pendingConversations(db, userId),
      db
        .from("inbox_items")
        // "*" so the sender (migration 0012) comes along when it exists
        .select("*")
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
    const activeOf = new Set(
      (connections.data ?? []).filter((c) => c.status === "active").map((c) => c.id as string)
    );
    const pending = (conversations.data ?? [])
      // a pending card whose connection was disconnected (revoked) or errored
      // reads nothing any more: she must reconnect before answering it
      .filter((c) => activeOf.has(c.connection_id as string))
      .map((c) => ({
        ...c,
        provider: providerOf.get(c.connection_id as string) ?? null,
        brand: brandScore(c),
      }))
      .sort(
        (a, b) =>
          Number(b.brand.likely) - Number(a.brand.likely) ||
          b.brand.score - a.brand.score ||
          strangerRank(a) - strangerRank(b) ||
          timeOf(b) - timeOf(a)
      )
      .slice(0, 30);

    // webhook channels (whatsapp_business) never poll, so last_synced_at stays
    // null and the card must speak of the latest pushed message instead.
    // All her conversations count, not just pending ones — a Yes'd chat is
    // exactly where the pushed messages are going.
    const lastActivity: Record<string, string | null> = {};
    {
      const { data: allConvs } = await db
        .from("conversations")
        .select("connection_id, last_message_at")
        .eq("user_id", userId)
        .not("last_message_at", "is", null);
      for (const c of allConvs ?? []) {
        const prev = lastActivity[c.connection_id as string] ?? null;
        const at = c.last_message_at as string;
        if (!prev || at > prev) lastActivity[c.connection_id as string] = at;
      }
    }

    return NextResponse.json({
      connections: connections.data ?? [],
      lastActivity,
      pending,
      // one card per WeChat sender (per connection): filed together
      items: groupNotes((items.data ?? []) as GroupableItem[]).map((g) => ({
        id: g.id,
        itemIds: g.itemIds,
        kind: g.kind,
        sender: g.sender,
        count: g.count,
        preview: g.preview[g.preview.length - 1] ?? "",
        previews: g.preview,
        createdAt: g.createdAt,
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

const BASE_FIELDS = "id, connection_id, peer_name, peer_handle, peer_follows, follows_peer, last_message_at, consent";
const SIGNAL_FIELDS = "peer_verified, peer_followers, peer_professional, peer_keywords, prescreen_work, prescreen_reason";

type PendingRow = BrandInput & {
  id: string;
  connection_id: string;
  peer_name: string | null;
  peer_handle: string | null;
  peer_follows: boolean | null;
  follows_peer: boolean | null;
  last_message_at: string | null;
  consent: string;
};

/**
 * A pending consent card nobody answered within 5 days is stale: the person
 * moved on, and keeping who/when rows around for ever is clutter. Same rule
 * for every channel (Instagram keeps 5 days too). Only pending cards are
 * deleted — a Yes (conversation + read history) or a No is a decision and
 * stays. Runs as part of the inbox load, so it needs no cron.
 */
async function expireStalePending(db: ReturnType<typeof supabaseAdmin>, userId: string) {
  const cutoff = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
  await db
    .from("conversations")
    .delete()
    .eq("user_id", userId)
    .eq("consent", "pending")
    .lt("last_message_at", cutoff);
}

/** Pending conversations with their brand signals; without them before migration 0007 runs. */
async function pendingConversations(db: ReturnType<typeof supabaseAdmin>, userId: string) {
  const query = (fields: string) =>
    db
      .from("conversations")
      .select(fields)
      .eq("user_id", userId)
      .eq("consent", "pending")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(50);
  const withSignals = await query(`${BASE_FIELDS}, ${SIGNAL_FIELDS}`);
  if (!withSignals.error) return withSignals as unknown as { data: PendingRow[] | null; error: null };
  return (await query(BASE_FIELDS)) as unknown as { data: PendingRow[] | null; error: { message: string } | null };
}
