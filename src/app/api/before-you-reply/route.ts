import { NextRequest, NextResponse } from "next/server";
import { redact } from "@/lib/redact";
import { extractTerms, getIlmuConfig, draftReply, type LedgerMessage } from "@/lib/ilmu";
import { computeMoneyAtRisk, formatRM, type RateCardEntry } from "@/lib/money";
import { textMentionsTerm } from "@/lib/termDedupe";
import { currentTerms } from "@/lib/currentTerms";
import { loadDeal } from "@/lib/dealAccess";
import { compareToLedger, rmRequests, scopeChanged, CONTEXT_MESSAGES, type LedgerTerm, type Flag } from "@/lib/compare";

export const maxDuration = 120;

type CheckBody = { dealId: string; newMessage: string };

/**
 * POST /api/before-you-reply
 * The before-you-reply check: paste the client's newest message, get an
 * instant verdict — what changes versus the saved ledger, what it costs
 * (RM at risk in code), and a ready reply. One model call: the last few
 * messages for context plus the new message. No scope change -> no draft.
 */
export async function POST(req: NextRequest) {
  try {
    const { dealId, newMessage } = (await req.json()) as CheckBody;
    if (!dealId || !newMessage) {
      return NextResponse.json({ error: "dealId and newMessage are required" }, { status: 400 });
    }
    // read access: the owner, or anyone trying the demo deal (this route saves nothing)
    const access = await loadDeal(dealId, "read");
    if (!access.ok) return access.response;
    const { db } = access;

    const [recent, savedTerms, card] = await Promise.all([
      // newest messages first, only as many as the context window needs
      db.from("messages").select().eq("deal_id", dealId).order("sent_at", { ascending: false }).limit(CONTEXT_MESSAGES),
      db.from("terms").select("id, kind, description, status, amount, created_at").eq("deal_id", dealId),
      db.from("rate_cards").select().eq("deal_id", dealId),
    ]);
    const rateCard: RateCardEntry[] = (card.data ?? []).map((c) => ({ item: c.item, amount: Number(c.amount) }));
    // comparisons judge against the CURRENT terms only: for fee, deadline and
    // payment_date the latest row of the kind is the value on the table now
    const grouped = currentTerms(
      (savedTerms.data ?? []).map((t) => ({ ...t, createdAt: Date.parse(t.created_at) })),
      (t) => t.createdAt
    );
    const ledger: LedgerTerm[] = grouped.current.map((t) => ({
      id: t.id,
      kind: t.kind,
      description: t.description,
      status: t.status,
      amount: t.amount == null ? null : Number(t.amount),
    }));

    const redacted = redact(newMessage).text;
    // put the context messages back in time order, then the new message last
    const contextRows = (recent.data ?? []).slice().reverse();
    const messages: LedgerMessage[] = [
      ...contextRows.map((m, i) => ({
        index: i,
        sender: m.sender as "creator" | "client",
        body: m.body,
      })),
      { index: contextRows.length, sender: "client" as const, body: redacted },
    ];
    const newIndex = contextRows.length;

    const cfg = getIlmuConfig();
    const result = await extractTerms(cfg, messages);
    // The model cites whichever message it thinks a term came from. When the
    // same ask already exists in the thread (she re-checks a message she also
    // imported), it cites the OLD copy and an index-only check would silently
    // drop the new term — so a term outside the new index is still kept when
    // its words heavily overlap the NEW message text. compareToLedger then
    // judges everything against the saved ledger (repeats, fee changes, decisions).
    const extracted = result.terms.filter((t) => {
      if (t.sourceMessageIndex >= newIndex) return true;
      return textMentionsTerm(redacted, t.description);
    }).map((t) => (t.sourceMessageIndex < newIndex ? { ...t, sourceMessageIndex: newIndex } : t));
    const flags = compareToLedger(extracted, newIndex, ledger);
    const changed = scopeChanged(flags);

    const newTerms = result.terms.filter((t) => t.sourceMessageIndex === newIndex);
    // RM at risk is computed from proposed (unagreed) asks only
    const risk = computeMoneyAtRisk(rmRequests(flags), rateCard);
    const verdict = {
      scopeChanged: changed,
      newTerms: newTerms.map((t) => ({
        kind: t.kind,
        description: t.description,
        status: t.status,
        amount: t.amount ?? null,
      })),
      moneyAtRisk: risk.total,
      moneyAtRiskLabel: risk.total > 0 ? `${formatRM(risk.total)} of unpaid work` : null,
      changes: risk.changes,
      droppedByQuoteCheck: result.droppedByQuoteCheck,
      flags,
    };

    let reply: string | null = null;
    if (changed) {
      // the flags say what changed versus the ledger; the model only ever sees the masked text
      reply = await draftReply(cfg, redacted, JSON.stringify(flags satisfies Flag[]), "polite");
    }

    return NextResponse.json({ ...verdict, suggestedReply: reply });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
