import { NextRequest, NextResponse } from "next/server";
import { coverageGaps } from "@/lib/chatImport";
import { loadDeal } from "@/lib/dealAccess";
import { currentTerms } from "@/lib/currentTerms";
import { alertsForRows } from "@/lib/alerts";

/**
 * GET /api/deals/:id — full deal payload for the ledger screen:
 * deal, messages (timeline), terms (ledger), rate card, coverage check, the
 * RM protected total, and the open-ask alerts computed on read (no new
 * table). Demo deals work without login. For fee, deadline and payment_date
 * the payload marks the current row of each kind and its history, so the
 * page shows one row per current value.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // the owner, or anyone for the demo deal
    const access = await loadDeal(id, "read");
    if (!access.ok) return access.response;
    const { db, deal } = access;

    const [messages, terms, card, outcomes] = await Promise.all([
      db.from("messages").select().eq("deal_id", id).order("sent_at"),
      db.from("terms").select("*, messages(body, sent_at, sender)").eq("deal_id", id).order("created_at"),
      db.from("rate_cards").select().eq("deal_id", id).order("created_at"),
      db.from("outcome_log").select().eq("deal_id", id).order("created_at"),
    ]);

    const rows = terms.data ?? [];
    // terms of one grouped kind form one negotiation line: current + history,
    // ordered by the time of the message each row came from
    const grouped = currentTerms(
      rows.map((t) => ({ ...t, sentAt: t.messages ? Date.parse(t.messages.sent_at) : Date.parse(t.created_at) })),
      (t) => t.sentAt
    );
    const historyOf = new Map<string, unknown[]>();
    for (const t of grouped.current) {
      const history = grouped.historyOf(t);
      if (history.length > 0) historyOf.set(t.id as string, history);
    }

    // open-ask alerts: the client's still-open terms against the current
    // agreed ledger, priced with the rate card; hidden once settled, edited,
    // or an outcome was logged for the flag kind after the term was created.
    // The same function powers the home page badge, so the two agree.
    const alerts = alertsForRows(
      rows,
      (card.data ?? []).map((c) => ({ item: c.item as string, amount: Number(c.amount) })),
      (outcomes.data ?? []).map((o) => ({
        flag_kind: o.flag_kind as string,
        created_at: o.created_at as string,
      }))
    );

    const dates = [
      ...new Set((messages.data ?? []).map((m) => m.sent_at.slice(0, 10))),
    ].sort();

    return NextResponse.json({
      deal,
      messages: messages.data ?? [],
      terms: rows,
      termHistory: historyOf,
      alerts,
      rateCard: card.data ?? [],
      outcomes: outcomes.data ?? [],
      coverage: {
        app: deal.app_source,
        dates,
        gaps: coverageGaps(dates),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
