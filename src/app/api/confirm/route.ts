import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

type ConfirmBody = { dealId: string; recap: string };

/**
 * POST /api/confirm
 * Stores the confirmation message the creator sends (the written record that
 * locks terms). It does not change term statuses.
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

    // The confirmation message is the written record. It does NOT change term
    // statuses; no route does yet (term editing is planned).
    return NextResponse.json({ ok: true, messageId: msg.id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
