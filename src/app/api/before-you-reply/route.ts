import { NextRequest, NextResponse } from "next/server";
import { redact } from "@/lib/redact";
import { extractTerms, getIlmuConfig, draftReply, type LedgerMessage } from "@/lib/ilmu";
import { computeMoneyAtRisk, formatRM, type RateCardEntry } from "@/lib/money";
import { normalizeForQuoteCheck } from "@/lib/quoteCheck";
import { loadDeal } from "@/lib/dealAccess";

export const maxDuration = 120;

type CheckBody = { dealId: string; newMessage: string };

/**
 * POST /api/before-you-reply
 * The before-you-reply check: paste the client's newest message, get an
 * instant verdict — what changes, what it costs (RM at risk in code), and
 * a ready reply. No scope change -> logged, no flag.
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

    const { data: existing } = await db
      .from("messages")
      .select()
      .eq("deal_id", dealId)
      .order("sent_at");
    const { data: card } = await db.from("rate_cards").select().eq("deal_id", dealId);
    const rateCard: RateCardEntry[] = (card ?? []).map((c) => ({ item: c.item, amount: Number(c.amount) }));

    const redacted = redact(newMessage).text;
    const messages: LedgerMessage[] = [
      ...(existing ?? []).map((m, i) => ({
        index: i,
        sender: m.sender as "creator" | "client",
        body: m.body,
      })),
      { index: (existing ?? []).length, sender: "client" as const, body: redacted },
    ].slice(-50); // stay within the per-call message limit

    const cfg = getIlmuConfig();
    const result = await extractTerms(cfg, messages);
    // The model cites whichever message it thinks a term came from. When the
    // same ask already exists in the thread (common: she re-checks a message
    // she also imported), it cites the OLD copy and an index-only filter
    // would silently drop the new term. So a dropped term is still kept when
    // its words heavily overlap the NEW message text.
    const newMsgWords = new Set(normalizeForQuoteCheck(redacted).split(" "));
    const newTerms = result.terms.filter((t) => {
      if (t.sourceMessageIndex >= (existing ?? []).length) return true;
      const words = normalizeForQuoteCheck(t.description).split(" ").filter((w) => w.length > 2);
      if (words.length === 0) return false;
      const hits = words.filter((w) => newMsgWords.has(w)).length;
      return hits / words.length >= 0.6;
    });

    const requests = newTerms
      .map((t) => ({ description: t.description }));

    // A new client ask is always worth flagging: any new term from the client
    // (even an unclear "other") is a potential scope change the creator must
    // see before replying. Silence would be the worst failure mode here.
    const scopeChanged = newTerms.length > 0;
    // RM at risk is computed from proposed (unagreed) asks only
    const risk = computeMoneyAtRisk(
      newTerms.filter((t) => t.status !== "agreed" && t.status !== "rejected").map((t) => ({ description: t.description })),
      rateCard
    );
    const verdict = {
      scopeChanged,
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
    };

    let reply: string | null = null;
    if (scopeChanged) {
      const context = JSON.stringify(verdict.changes);
      // the model only ever sees the masked text
      reply = await draftReply(cfg, redacted, context, "polite");
    }

    return NextResponse.json({ ...verdict, suggestedReply: reply });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
