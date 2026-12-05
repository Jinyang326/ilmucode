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
 * Body: { itemId | itemIds, dealId } or { itemId | itemIds, newDealName }.
 * itemIds files a whole WeChat card (one sender's notes) together: every
 * item must be hers and not filed yet. Each item's masked text is parsed the
 * same way as the paste import (WhatsApp date lines first, then the plain
 * "Me:"/"Client:" fallback), in the order the items arrived, and appended to
 * the chosen or a new deal in one step (one extraction for the group).
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to assign an item." }, { status: 401 });
  }

  let body: { itemId?: string; itemIds?: unknown; dealId?: string; newDealName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const ids: string[] = Array.isArray(body.itemIds)
    ? [...new Set(body.itemIds.filter((x): x is string => typeof x === "string" && x !== ""))]
    : body.itemId
      ? [body.itemId]
      : [];
  if (ids.length === 0 || (!body.dealId && !body.newDealName)) {
    return NextResponse.json({ error: "itemId (or itemIds) and dealId (or newDealName) are required" }, { status: 400 });
  }
  if (ids.length > 50) {
    return NextResponse.json({ error: "at most 50 items at a time" }, { status: 400 });
  }

  try {
    const db = supabaseAdmin();
    const { data: found, error: readError } = await db
      .from("inbox_items")
      .select("id, user_id, kind, masked_text, connection_id, assigned_deal_id, created_at")
      .in("id", ids);
    if (readError) throw new Error(readError.message);
    const items = (found ?? []).filter((i) => i.user_id === userId);
    if (items.length !== ids.length) {
      return NextResponse.json({ error: "item not found" }, { status: 404 });
    }
    if (items.some((i) => i.assigned_deal_id != null)) {
      return NextResponse.json({ error: "Some of these notes were already filed. Reload the inbox." }, { status: 409 });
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
    // here, with the same parser order as the paste import. Items go in the
    // order they arrived; a note without its own dates (plain text) is timed
    // from when it arrived, so the group keeps its order in the ledger.
    const ordered = [...items].sort(
      (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))
    );
    const parsed: ReturnType<typeof parseChatLikeImport>["messages"] = [];
    const senders: string[] = [];
    for (const item of ordered) {
      const r = parseChatLikeImport(item.masked_text, "Me");
      if (r.senders.length === 0) {
        const at = new Date(item.created_at as string).getTime();
        r.messages.forEach((m, i) => parsed.push({ ...m, sentAt: new Date(at + i * 1000) }));
      } else {
        parsed.push(...r.messages);
      }
      for (const s of r.senders) if (!senders.includes(s)) senders.push(s);
    }

    const r = await appendToDeal(db, {
      dealId,
      ownerId: userId,
      messages: parsed,
      names: senders,
      // one source for the group: deleting it from the campaign removes the group
      source: { kind: "note", ref: ordered[0].id as string },
    });

    await db.from("inbox_items").update({ assigned_deal_id: dealId }).in("id", ids);
    return NextResponse.json({
      dealId,
      filed: ids.length,
      ...r,
      warning: oneSidedWarning(parsed, senders),
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
