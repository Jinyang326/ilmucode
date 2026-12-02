import { NextRequest, NextResponse } from "next/server";
import { computeRmProtected } from "@/lib/money";
import { loadDeal } from "@/lib/dealAccess";
import { normalizeForQuoteCheck } from "@/lib/quoteCheck";

type OutcomeBody = {
  dealId: string;
  flagKind: string;
  amountAtRisk: number;
  outcome: "pushed_back" | "re_priced" | "accepted";
  /** the negotiated price, for re_priced */
  newPrice?: number;
  /** descriptions of the flagged terms, used to find which ledger rows this decision settles */
  termDescriptions?: string[];
};

/**
 * POST /api/outcome
 * The three taps are the decisive moment for the flagged terms:
 *  - pushed_back  -> those terms become Rejected (I said no)
 *  - accepted     -> those terms become Agreed   (I said yes)
 *  - re_priced    -> amount becomes the negotiated price, status Agreed
 * RM protected is computed over acted-on flags as before.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as OutcomeBody;
    if (!body.dealId || !body.outcome || typeof body.amountAtRisk !== "number") {
      return NextResponse.json({ error: "dealId, amountAtRisk and outcome are required" }, { status: 400 });
    }
    // owner only; the demo deal is read-only
    const access = await loadDeal(body.dealId, "write");
    if (!access.ok) return access.response;
    const { db } = access;

    const { error } = await db.from("outcome_log").insert({
      deal_id: body.dealId,
      flag_kind: body.flagKind ?? "scope change",
      amount_at_risk: body.newPrice ?? body.amountAtRisk,
      outcome: body.outcome,
      acted_on: true,
    });
    if (error) throw new Error(error.message);

    // settle the flagged terms in the ledger
    let settled = 0;
    const descriptions = body.termDescriptions ?? [];
    if (descriptions.length > 0) {
      const { data: openTerms } = await db
        .from("terms")
        .select("id, description, status")
        .eq("deal_id", body.dealId)
        .in("status", ["proposed", "unclear"]);
      const wanted: string[] = [];
      for (const t of openTerms ?? []) {
        const words = normalizeForQuoteCheck(t.description as string)
          .split(" ")
          .filter((w) => w.length > 2);
        if (words.length === 0) continue;
        for (const d of descriptions) {
          const flagWords = new Set(normalizeForQuoteCheck(d).split(" "));
          const hits = words.filter((w) => flagWords.has(w)).length;
          if (hits / words.length >= 0.6) { wanted.push(t.id as string); break; }
        }
      }
      if (wanted.length > 0) {
        const update: Record<string, unknown> = {
          updated_by: "creator",
          updated_at: new Date().toISOString(),
        };
        if (body.outcome === "accepted") update.status = "agreed";
        if (body.outcome === "pushed_back") update.status = "rejected";
        if (body.outcome === "re_priced") {
          update.status = "agreed";
          if (typeof body.newPrice === "number") update.amount = body.newPrice;
        }
        await db.from("terms").update(update).in("id", wanted);
        settled = wanted.length;
      }
    }

    const { data: rows } = await db
      .from("outcome_log")
      .select("amount_at_risk, outcome, acted_on")
      .eq("deal_id", body.dealId);
    const rmProtected = computeRmProtected(
      (rows ?? []).map((r) => ({
        amountAtRisk: Number(r.amount_at_risk),
        outcome: r.outcome as "pushed_back" | "re_priced" | "accepted",
        actedOn: r.acted_on,
      }))
    );
    return NextResponse.json({ ok: true, rmProtected, settled });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
