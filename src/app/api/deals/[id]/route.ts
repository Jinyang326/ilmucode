import { NextRequest, NextResponse } from "next/server";
import { coverageGaps } from "@/lib/chatImport";
import { loadDeal } from "@/lib/dealAccess";
import { currentTerms } from "@/lib/currentTerms";
import { alertsForRows } from "@/lib/alerts";

/**
 * GET /api/deals/:id — full deal payload for the ledger screen:
 * deal, messages (timeline), terms (ledger), coverage check, the
 * latest price (current fee row + status + earlier amounts), and the open-ask alerts computed on read (no new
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

    const [messages, terms, card] = await Promise.all([
      db.from("messages").select().eq("deal_id", id).order("sent_at"),
      db.from("terms").select("*, messages(body, sent_at, sender)").eq("deal_id", id).order("created_at"),
      // the rate card UI is gone; rows saved before still price the alerts
      db.from("rate_cards").select().eq("deal_id", id).order("created_at"),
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
    // agreed ledger, priced with the rate card; hidden once settled or edited.
    // The same function powers the home page badge, so the two agree.
    const alerts = alertsForRows(
      rows,
      (card.data ?? []).map((c) => ({ item: c.item as string, amount: Number(c.amount) }))
    );

    // the last price talked about: the current fee row (latest by the message
    // it came from) with its status, and the earlier amounts on the same line
    const feeRow = grouped.current.find((t) => t.kind === "fee");
    const latestPrice = feeRow
      ? {
          termId: feeRow.id as string,
          amount: feeRow.amount != null ? Number(feeRow.amount) : null,
          description: feeRow.description as string,
          status: feeRow.status as string,
          quote: feeRow.quote as string,
          sentAt: feeRow.messages ? (feeRow.messages.sent_at as string) : (feeRow.created_at as string),
          earlier: grouped.historyOf(feeRow).map((h) => ({
            amount: h.amount != null ? Number(h.amount) : null,
            description: h.description as string,
          })),
        }
      : null;

    const dates = [
      ...new Set((messages.data ?? []).map((m) => m.sent_at.slice(0, 10))),
    ].sort();

    return NextResponse.json({
      deal,
      messages: messages.data ?? [],
      terms: rows,
      termHistory: Object.fromEntries(historyOf),
      alerts,
      latestPrice,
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
