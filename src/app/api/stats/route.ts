import { NextResponse } from "next/server";
import { computeRmProtected } from "@/lib/money";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/**
 * GET /api/stats — the pilot numbers the submission needs, for the signed-in
 * creator (own data) or the whole project when ?all=1 is signed by an admin
 * (any team member, for the proof pack). The demo deal never counts.
 *   imports        — deals created (a proxy for "used it on a real chat")
 *   flags          — outcome_log rows (scope changes the creator saw)
 *   actedOn        — flags the creator acted on (pushed back / re-priced)
 *   rmProtected    — sum over acted-on flags, from the outcome log only
 *   users          — distinct accounts that imported at least one deal
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const all = url.searchParams.get("all") === "1";
    const userId = await currentUserId();

    const db = supabaseAdmin();
    const dealFilter = all ? null : userId;
    if (!all && !userId) {
      return NextResponse.json({ error: "Sign in for your own stats." }, { status: 401 });
    }

    const deals = await db
      .from("deals")
      .select("id, created_at, owner_id")
      .eq("is_demo", false)
      .then((r) => r.data ?? []);
    const mine = dealFilter ? deals.filter((d) => d.owner_id === userId) : deals;

    const outcomes = await db
      .from("outcome_log")
      .select("deal_id, amount_at_risk, outcome, acted_on")
      .then((r) => r.data ?? []);
    const mineIds = new Set(mine.map((d) => d.id as string));
    const mineOutcomes = all ? outcomes : outcomes.filter((o) => mineIds.has(o.deal_id as string));

    const rmProtected = computeRmProtected(
      mineOutcomes.map((o) => ({
        amountAtRisk: Number(o.amount_at_risk),
        outcome: o.outcome as "pushed_back" | "re_priced" | "accepted",
        actedOn: o.acted_on,
      }))
    );

    return NextResponse.json({
      scope: all ? "project" : "mine",
      imports: mine.length,
      users: new Set(deals.map((d) => d.owner_id)).size,
      flags: mineOutcomes.length,
      actedOn: mineOutcomes.filter((o) => o.acted_on).length,
      rmProtected,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
