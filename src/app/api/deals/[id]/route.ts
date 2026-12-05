import { NextRequest, NextResponse } from "next/server";
import { coverageGaps } from "@/lib/chatImport";
import { loadDeal } from "@/lib/dealAccess";
import { currentTerms } from "@/lib/currentTerms";
import { latestPrice } from "@/lib/latestPrice";
import { alertsForRows } from "@/lib/alerts";
import { groupSources } from "@/lib/messageSources";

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

    // the last price talked about: the current main fee row (latest by the
    // message it came from) with its status, the earlier amounts on the same
    // line, and the add-on fees on top of it — total = main fee + agreed add-ons
    const currentFees = grouped.current.filter((t) => t.kind === "fee");
    const price = latestPrice(
      currentFees.map((t) => ({
        id: t.id as string,
        kind: t.kind,
        addon: t.addon === true,
        amount: t.amount,
        description: t.description as string,
        status: t.status as string,
      }))
    );
    // feeRow is the full current main fee row, with the join fields the card shows
    const feeRow = currentFees.find((t) => t.addon !== true) ?? null;
    const feeHistory = feeRow ? grouped.historyOf(feeRow) : [];
    const latestPricePayload = feeRow
      ? {
          termId: feeRow.id as string,
          amount: feeRow.amount != null ? Number(feeRow.amount) : null,
          description: feeRow.description as string,
          status: feeRow.status as string,
          quote: feeRow.quote as string,
          sentAt: feeRow.messages ? (feeRow.messages.sent_at as string) : (feeRow.created_at as string),
          earlier: feeHistory.map((h) => ({
            amount: h.amount != null ? Number(h.amount) : null,
            description: h.description as string,
          })),
          addons: price.addons,
          total: price.total,
        }
      : price.addons.length > 0 || price.total != null
        ? {
            termId: price.addons[0]?.termId ?? "",
            amount: null,
            description: "",
            status: "",
            quote: "",
            sentAt: "",
            earlier: [],
            addons: price.addons,
            total: price.total,
          }
        : null;

    // what was added to this campaign, as items she can delete; a synced
    // chat is named after the person and the app it came from
    const sourceItems = groupSources(messages.data ?? []);
    const chatRefs = sourceItems.filter((x) => x.kind === "chat").map((x) => x.ref as string);
    const chatLabel = new Map<string, string>();
    if (chatRefs.length > 0) {
      const { data: convs } = await db
        .from("conversations")
        .select("id, peer_name, peer_handle, connections(provider)")
        .in("id", chatRefs);
      const APP: Record<string, string> = { instagram: "Instagram", whatsapp_business: "WhatsApp", wechat: "WeChat" };
      for (const c of (convs ?? []) as { id: string; peer_name: string | null; peer_handle: string | null; connections?: { provider?: string } | null }[]) {
        const app = APP[c.connections?.provider ?? ""] ?? "Chat";
        chatLabel.set(c.id, `${app} chat with ${c.peer_name || c.peer_handle || "someone"}`);
      }
    }
    const sources = sourceItems.map((x) => ({
      ...x,
      label:
        x.kind === "chat"
          ? chatLabel.get(x.ref as string) ?? "Synced chat"
          : x.kind === "screenshots"
            ? "Screenshots"
            : x.kind === "note"
              ? "WeChat note"
              : x.kind === "import"
                ? "Imported chat"
                : "Earlier messages",
    }));

    const dates = [
      ...new Set((messages.data ?? []).map((m) => m.sent_at.slice(0, 10))),
    ].sort();

    return NextResponse.json({
      deal,
      messages: messages.data ?? [],
      terms: rows,
      termHistory: Object.fromEntries(historyOf),
      alerts,
      latestPrice: latestPricePayload,
      sources,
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

/** PATCH /api/deals/:id — the owner renames the campaign. Body: { name }. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;
  let body: { name?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  if (!name) return NextResponse.json({ error: "Give the campaign a name." }, { status: 400 });
  const { error } = await access.db.from("deals").update({ client_name: name }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ name });
}
