import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { textMentionsTerm } from "@/lib/termDedupe";
import { currentTerms } from "@/lib/currentTerms";

type OutcomeBody = {
  dealId: string;
  flagKind: string;
  amountAtRisk: number;
  outcome: "pushed_back" | "re_priced" | "accepted";
  /** the negotiated price, for re_priced */
  newPrice?: number;
  /** exact term ids to settle — the alert banner sends these, so a similar-sounding ask is never caught by mistake */
  termIds?: string[];
  /** descriptions of the flagged terms, used to find which ledger rows this decision settles */
  termDescriptions?: string[];
};

/**
 * POST /api/outcome
 * The three taps are the decisive moment for the flagged terms:
 *  - pushed_back  -> those terms become Rejected (I said no)
 *  - accepted     -> those terms become Agreed   (I said yes)
 *  - re_priced    -> needs newPrice; a fee ask takes it as its amount, any
 *                    other ask becomes Agreed and gains an agreed add-on fee
 *                    row at newPrice (so the latest price rises by it)
 * Records the decision and settles the matching ledger terms.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as OutcomeBody;
    if (!body.dealId || !body.outcome || typeof body.amountAtRisk !== "number") {
      return NextResponse.json({ error: "dealId, amountAtRisk and outcome are required" }, { status: 400 });
    }
    // re-priced means a new price was agreed: without one the ask would be
    // marked agreed as written, the same as Accepted
    if (
      body.outcome === "re_priced" &&
      (typeof body.newPrice !== "number" || !Number.isFinite(body.newPrice) || body.newPrice < 0)
    ) {
      return NextResponse.json({ error: "A new price is required." }, { status: 400 });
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

    // settle the flagged terms in the ledger — the CURRENT rows only (for
    // fee/deadline/payment_date the latest row of the kind is what is decided).
    // termIds settle EXACTLY those rows (the alert banner); termDescriptions
    // fall back to a description match (the before-you-reply flow), which can
    // catch a similar-sounding ask — that is why the banner uses ids.
    let settled = 0;
    const ids = (body.termIds ?? []).filter((tid) => typeof tid === "string" && tid.length > 0);
    const descriptions = body.termDescriptions ?? [];
    if (ids.length > 0 || descriptions.length > 0) {
      const { data: allTerms } = await db
        .from("terms")
        .select("id, kind, description, status, created_at, quote, source_message_id")
        .eq("deal_id", body.dealId);
      const grouped = currentTerms(
        (allTerms ?? []).map((t) => ({ ...t, createdAt: Date.parse(t.created_at) })),
        (t) => t.createdAt
      );
      const openTerms = grouped.current.filter((t) => t.status === "proposed" || t.status === "unclear");
      const wanted: string[] = [];
      if (ids.length > 0) {
        const idSet = new Set(ids);
        for (const t of openTerms) {
          if (idSet.has(t.id as string)) wanted.push(t.id as string);
        }
      } else {
        for (const t of openTerms) {
          if (descriptions.some((d) => textMentionsTerm(d, t.description as string))) {
            wanted.push(t.id as string);
          }
        }
      }
      if (wanted.length > 0) {
        const update: Record<string, unknown> = {
          updated_by: "creator",
          updated_at: new Date().toISOString(),
        };
        if (body.outcome === "accepted") update.status = "agreed";
        if (body.outcome === "pushed_back") update.status = "rejected";
        if (body.outcome !== "re_priced") {
          await db.from("terms").update(update).in("id", wanted);
        } else {
          // re-priced: a fee ask takes the new amount; any other ask (an
          // extra story, raw files) is agreed as written and its new price
          // becomes an agreed add-on fee row, so the latest price rises by it
          const newPrice = body.newPrice as number;
          const byId = new Map(openTerms.map((t) => [t.id as string, t]));
          const feeIds = wanted.filter((tid) => byId.get(tid)?.kind === "fee");
          const otherIds = wanted.filter((tid) => byId.get(tid)?.kind !== "fee");
          if (feeIds.length > 0) {
            await db.from("terms").update({ ...update, status: "agreed", amount: newPrice }).in("id", feeIds);
          }
          if (otherIds.length > 0) {
            await db.from("terms").update({ ...update, status: "agreed" }).in("id", otherIds);
            const addonRows = otherIds.map((tid) => {
              const ask = byId.get(tid) as Record<string, unknown>;
              return {
                deal_id: body.dealId,
                kind: "fee",
                addon: true,
                status: "agreed",
                amount: newPrice,
                description: `${ask.description as string} (re-priced)`,
                quote: (ask.quote as string | null) ?? "",
                source_message_id: (ask.source_message_id as string | null) ?? null,
                updated_by: "creator",
              };
            });
            const { error: addonErr } = await db.from("terms").insert(addonRows);
            // before migration 0009 there is no addon column: a plain fee row
            // would replace the campaign price, so the ask stays agreed only
            if (addonErr && !/addon/.test(addonErr.message)) throw new Error(addonErr.message);
          }
        }
        settled = wanted.length;
      }
    }

    return NextResponse.json({ ok: true, settled });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
