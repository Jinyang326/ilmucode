import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { normalizeForQuoteCheck } from "@/lib/quoteCheck";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "@/lib/ilmu";

type ConfirmBody = { dealId: string; recap: string };

/**
 * POST /api/confirm
 * Stores the confirmation message the creator sends (the written record that
 * locks terms). Then, in one AI pass over the recap:
 *  - terms the recap names among the ledger's open terms move to Agreed
 *    (word match in code, never trusting the model)
 *  - NEW terms the recap mentions (e.g. the Douyin video just negotiated)
 *    are inserted as Agreed, sourced to this confirmation message
 * Open terms the recap does not name stay untouched.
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

    // ---- 1. lock open terms the recap names (word match in code) ----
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
        .filter((w) => w.length > 2);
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

    // ---- 2. grow the ledger: new terms the recap mentions ----
    // One light AI pass on the recap only. The quote is the recap itself, so
    // every extracted term passes the quote check by construction. These
    // records are the timeline of how the deal grew after the original import.
    let added = 0;
    if (recap.length > 20) {
      const { data: existing } = await db.from("terms").select("description").eq("deal_id", dealId);
      const existingWords = (existing ?? []).map((t) => normalizeForQuoteCheck(t.description as string));
      const cfg = getIlmuConfig();
      const recapMessages: LedgerMessage[] = [{ index: 0, sender: "creator", body: recap }];
      const result = await extractTerms(cfg, recapMessages);
      const fresh = result.terms.filter((t) => {
        if (t.status === "rejected") return false;
        const norm = normalizeForQuoteCheck(t.description);
        if (!norm) return false;
        // skip terms the ledger already has (same words, e.g. the old fee)
        return !existingWords.some((e) => {
          const a = new Set(e.split(" "));
          const b = norm.split(" ").filter((w) => w.length > 2);
          if (b.length === 0) return false;
          const hits = b.filter((w) => a.has(w)).length;
          return hits / b.length >= 0.6;
        });
      });
      if (fresh.length > 0) {
        const { error: termErr } = await db.from("terms").insert(
          fresh.map((t) => ({
            deal_id: dealId,
            kind: t.kind,
            description: t.description,
            quote: t.quote,
            source_message_id: msg.id,
            // the creator PROPOSED this in the recap; it becomes agreed only
            // when the outcome taps say so (I said yes / re-priced) or the
            // client's later message confirms it
            status: "proposed" as const,
            amount: t.amount ?? null,
            updated_by: "creator",
          }))
        );
        if (termErr) throw new Error(termErr.message);
        added = fresh.length;
      }
    }

    return NextResponse.json({
      ok: true,
      messageId: msg.id,
      confirmedTerms: confirmed.length,
      addedTerms: added,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
