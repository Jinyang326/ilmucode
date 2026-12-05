import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { paidAmountOf, priceOfTerms } from "@/lib/dealPrice";

/**
 * POST /api/deals/:id/paid — the owner marks the campaign paid (today) or
 * not paid. Body: { paid: boolean }. Feeds "Received last month".
 *
 * paid:true computes the deal's latest price on the server (the same
 * currentTerms + latestPrice as GET /api/deals/:id) and refuses when there
 * is no amount, so a campaign can never be marked paid at RM0 by mistake.
 * The amount is stored (migration 0011), never sent by the client.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;

  let body: { paid?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof body.paid !== "boolean") {
    return NextResponse.json({ error: "paid (true or false) is required" }, { status: 400 });
  }

  const paidAt = body.paid ? new Date().toISOString() : null;
  let paidAmount: number | null = null;
  if (body.paid) {
    // the server computes the amount from the deal's CURRENT terms; the client
    // never sends it, so the stored figure can never disagree with the ledger
    const { data: terms } = await access.db
      .from("terms")
      .select("*, messages(sent_at)")
      .eq("deal_id", id);
    paidAmount = paidAmountOf(priceOfTerms(terms ?? []).price);
    if (paidAmount == null) {
      return NextResponse.json({ error: "No price to mark as paid" }, { status: 400 });
    }
  }

  // Before 0011 the column does not exist: retry without paid_amount, so
  // marking paid keeps working (same fallback pattern as insertTerms)
  const { error } = await access.db
    .from("deals")
    .update({ paid_at: paidAt, paid_amount: paidAmount })
    .eq("id", id);
  if (error) {
    if (!/paid_amount/.test(error.message)) {
      const hint = error.message.includes("paid_at") ? " Run supabase/migrations/0006_deal_paid_at.sql first." : "";
      return NextResponse.json({ error: error.message + hint }, { status: 500 });
    }
    const retry = body.paid
      ? await access.db.from("deals").update({ paid_at: paidAt }).eq("id", id)
      : await access.db.from("deals").update({ paid_at: null }).eq("id", id);
    if (retry.error) {
      return NextResponse.json({ error: retry.error.message }, { status: 500 });
    }
  }
  return NextResponse.json({ paidAt, paidAmount });
}
