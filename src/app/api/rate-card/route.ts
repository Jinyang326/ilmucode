import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

type RateCardBody = { dealId: string; items: { item: string; amount: number }[] };

/** POST /api/rate-card — the creator sets her rate card once per deal. */
export async function POST(req: NextRequest) {
  try {
    const { dealId, items } = (await req.json()) as RateCardBody;
    if (!dealId || !Array.isArray(items)) {
      return NextResponse.json({ error: "dealId and items are required" }, { status: 400 });
    }
    // owner only; the demo deal is read-only
    const access = await loadDeal(dealId, "write");
    if (!access.ok) return access.response;
    const { db } = access;
    const { error: delErr } = await db.from("rate_cards").delete().eq("deal_id", dealId);
    if (delErr) throw new Error(delErr.message);
    if (items.length > 0) {
      const { error } = await db
        .from("rate_cards")
        .insert(items.map((i) => ({ deal_id: dealId, item: i.item, amount: i.amount })));
      if (error) throw new Error(error.message);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
