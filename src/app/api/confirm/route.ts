import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { normalizeForQuoteCheck } from "@/lib/quoteCheck";

type ConfirmBody = { dealId: string; recap: string };

/**
 * POST /api/confirm
 * Stores the confirmation message the creator sends (the written record that
 * locks terms). Terms the recap actually names move to Agreed — matched by
 * word overlap in code, never by trusting the model. Proposed terms the recap
 * does not name stay proposed.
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

    // match recap words against each open term's description; >=60% of the
    // term's content words appearing in the recap counts as "the recap names it"
    const recapWords = new Set(normalizeForQuoteCheck(recap).split(" "));
    const { data: openTerms } = await db
      .from("terms")
      .select("id, description")
      .eq("deal_id", dealId)
      .in("status", ["proposed", "unclear"]);
    const confirmed: string[] = [];
    for (const t of openTerms ?? []) {
      const words = normalizeForQuoteCheck(t.description as string)
        .split(" ")
        .filter((w) => w.length > 2); // skip filler words
      if (words.length === 0) continue;
      const hits = words.filter((w) => recapWords.has(w)).length;
      if (hits / words.length >= 0.6) confirmed.push(t.id as string);
    }
    if (confirmed.length > 0) {
      await db
        .from("terms")
        .update({ status: "agreed", updated_by: "creator", updated_at: sentAt.toISOString() })
        .in("id", confirmed);
    }

    return NextResponse.json({ ok: true, messageId: msg.id, confirmedTerms: confirmed.length });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
