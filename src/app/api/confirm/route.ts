import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

type ConfirmBody = { dealId: string; recap: string };

/**
 * POST /api/confirm
 * Stores the confirmation message the creator sends (the written record that
 * locks terms) and marks the confirmed terms as Agreed.
 */
export async function POST(req: NextRequest) {
  try {
    const { dealId, recap } = (await req.json()) as ConfirmBody;
    if (!dealId || !recap) {
      return NextResponse.json({ error: "dealId and recap are required" }, { status: 400 });
    }
    // owner only; the demo deal is read-only
    const access = await loadDeal(dealId, "write");
    if (!access.ok) return access.response;
    const { db } = access;

    const sentAt = new Date();
    const { data: msg, error } = await db
      .from("messages")
      .insert({ deal_id: dealId, sender: "creator", sent_at: sentAt.toISOString(), body: recap })
      .select()
      .single();
    if (error) throw new Error(error.message);

    // terms listed in the recap are now agreed by both sides
    await db.from("terms").update({ status: "agreed", updated_by: "creator" }).eq("deal_id", dealId);

    return NextResponse.json({ ok: true, messageId: msg.id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
