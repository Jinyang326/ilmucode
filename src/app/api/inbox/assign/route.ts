import { NextRequest, NextResponse } from "next/server";

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { appendToDeal } from "@/lib/ingest/appendToDeal";
import { parsePlainText } from "@/lib/chatImport";

// the assign runs the ILMU extraction, which needs the full Vercel Hobby budget
export const maxDuration = 300;

/**
 * POST /api/inbox/assign — signed-in creators only.
 * Body: { itemId, dealId } or { itemId, newDealName }.
 * The item's masked text is parsed by the plain-text parser (OCR text is
 * already Me:/Client: lines) and appended to the chosen or a new deal.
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

    // the item text is already masked at capture; only the sender split runs here
    const parsed = parsePlainText(item.masked_text, "Me");
    const r = await appendToDeal(db, {
      dealId,
      ownerId: userId,
      messages: parsed,
      names: [],
      source: { kind: "note", ref: body.itemId },
    });

    await db.from("inbox_items").update({ assigned_deal_id: dealId }).eq("id", body.itemId);
    return NextResponse.json({ dealId, ...r });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
