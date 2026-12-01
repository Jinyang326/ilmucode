import { NextRequest, NextResponse } from "next/server";
import { computeRmProtected } from "@/lib/money";
import { loadDeal } from "@/lib/dealAccess";

type OutcomeBody = {
  dealId: string;
  flagKind: string;
  amountAtRisk: number;
  outcome: "pushed_back" | "re_priced" | "accepted";
};

/**
 * POST /api/outcome
 * After each flag the creator taps pushed back / re-priced / accepted.
 * "RM protected" is summed from these taps over acted-on flags.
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
      amount_at_risk: body.amountAtRisk,
      outcome: body.outcome,
      acted_on: true,
    });
    if (error) throw new Error(error.message);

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
    return NextResponse.json({ ok: true, rmProtected });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
