import { NextRequest, NextResponse } from "next/server";

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { appendToDeal } from "@/lib/ingest/appendToDeal";
import { parseChatLikeImport } from "@/lib/chatImport";

// the assign runs the ILMU extraction, which needs the full Vercel Hobby budget
export const maxDuration = 300;

/**
 * The paste import's one-sided check: when the chat clearly has more than
 * one sender but every message landed on one side, the display name almost
 * certainly did not match. The item is still filed — the ledger keeps the
 * text — but the creator is told, so she can fix the split.
 */
function oneSidedWarning(
  messages: { sender: "creator" | "client" }[],
  senders: string[]
): string | null {
  if (messages.length === 0 || senders.length < 2) return null;
  const creatorCount = messages.filter((m) => m.sender === "creator").length;
  const oneSided = creatorCount === 0 || creatorCount === messages.length;
  return oneSided
    ? "None of the messages were recognised as yours — the ledger has the chat, but who said what may be wrong. Check the campaign, or re-file it with your name as it appears in the chat."
    : null;
}

/**
 * POST /api/inbox/assign — signed-in creators only.
 * Body: { itemId, dealId } or { itemId, newDealName }.
 * The item's masked text is parsed the same way as the paste import
 * (WhatsApp date lines first, then the plain "Me:"/"Client:" fallback) and
 * appended to the chosen or a new deal.
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to assign an item." }, { status: 401 });
  }

  let body: { itemId?: string; dealId?: string; newDealName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (!body.itemId || (!body.dealId && !body.newDealName)) {
    return NextResponse.json({ error: "itemId and dealId (or newDealName) are required" }, { status: 400 });
  }

  try {
    const db = supabaseAdmin();
    const { data: item } = await db
      .from("inbox_items")
      .select("id, user_id, kind, masked_text, connection_id")
      .eq("id", body.itemId)
      .maybeSingle();
    if (!item || item.user_id !== userId) {
      return NextResponse.json({ error: "item not found" }, { status: 404 });
    }
    if (body.dealId) {
      const { data: deal } = await db
        .from("deals")
        .select("id, owner_id")
        .eq("id", body.dealId)
        .maybeSingle();
      if (!deal || deal.owner_id !== userId) {
        return NextResponse.json({ error: "deal not found" }, { status: 404 });
      }
    }

    let dealId = body.dealId ?? null;
    if (!dealId) {
      const { data: deal, error } = await db
        .from("deals")
        .insert({ owner_id: userId, client_name: body.newDealName, app_source: "wechat", is_demo: false })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      dealId = deal.id as string;
    }

    // the item text is already masked at capture; only the sender split runs
    // here, with the same parser order as the paste import
    const { messages: parsed, senders } = parseChatLikeImport(item.masked_text, "Me");
    const r = await appendToDeal(db, {
      dealId,
      ownerId: userId,
      messages: parsed,
      names: senders,
      source: { kind: "note", ref: body.itemId },
    });

    await db.from("inbox_items").update({ assigned_deal_id: dealId }).eq("id", body.itemId);
    return NextResponse.json({
      dealId,
      ...r,
      warning: oneSidedWarning(parsed, senders),
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
