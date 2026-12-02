import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { parseWhatsApp, parsePlainText } from "@/lib/chatImport";
import { redactMessages, redactNames } from "@/lib/redact";
import { extractTerms, getIlmuConfig, IlmuError, type LedgerMessage } from "@/lib/ilmu";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

// long chats are read in several model calls; 300 s is the Vercel Hobby limit
export const maxDuration = 300;

type ImportBody = {
  clientName: string;
  appSource: "whatsapp" | "instagram" | "xiaohongshu" | "paste";
  creatorName?: string;
  chatText?: string;
};

/**
 * POST /api/import — signed-in creators only.
 * Body: { clientName, appSource, creatorName?, chatText }
 * Flow: parse -> redact (code) -> ILMU extraction -> quote check (code)
 * -> store deal/messages/terms under the creator's account. Nothing is
 * saved until extraction succeeds, so a failed import leaves no half deal.
 * Demo deals are made only by scripts/seed-demo.mjs.
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to import a chat." }, { status: 401 });
  }

  const db = supabaseAdmin();
  let dealId: string | null = null;
  try {
    const body = (await req.json()) as ImportBody;
    if (!body.clientName || !body.appSource || !body.chatText) {
      return NextResponse.json({ error: "clientName, appSource and chatText are required" }, { status: 400 });
    }

    let parsed = parseWhatsApp(body.chatText, body.creatorName ?? "Me");
    // no WhatsApp date lines at all: treat the text as plain lines from any app
    const usedWhatsAppParser = parsed.messages.length > 0;
    if (!usedWhatsAppParser) {
      parsed = { messages: parsePlainText(body.chatText, body.creatorName ?? "Me"), systemLines: [], senders: [] };
    }
    const { messages } = parsed;
    if (messages.length === 0) {
      return NextResponse.json({ error: "no messages parsed — check the export format" }, { status: 400 });
    }
    if (messages.length > 500) {
      return NextResponse.json({ error: "chat too long; split into chunks of 500 messages" }, { status: 400 });
    }

    // redaction before the AI sees anything; sender display names too, but
    // only when the WhatsApp parser read the chat (the plain-text fallback
    // has no senders to mask)
    const redacted = redactMessages(messages).map((m) =>
      usedWhatsAppParser ? { ...m, body: redactNames(m.body, parsed.senders).text } : m
    ).map((m) => ({ ...m, id: randomUUID() }));
    const ledgerMessages: LedgerMessage[] = redacted.map((m, i) => ({
      index: i,
      sender: m.sender,
      body: m.body,
    }));

    // extract first: if the model call fails, nothing has been saved
    const result = await extractTerms(getIlmuConfig(), ledgerMessages);

    const { data: deal, error: dealErr } = await db
      .from("deals")
      .insert({ owner_id: userId, client_name: body.clientName, app_source: body.appSource, is_demo: false })
      .select("id")
      .single();
    if (dealErr) throw new Error(dealErr.message);
    dealId = deal.id as string;

    // message ids are set here, so each term points at the right message without relying on insert order
    const { error: msgErr } = await db.from("messages").insert(
      redacted.map((m) => ({
        id: m.id,
        deal_id: dealId,
        sender: m.sender,
        sent_at: m.sentAt.toISOString(),
        body: m.body,
      }))
    );
    if (msgErr) throw new Error(msgErr.message);

    if (result.terms.length > 0) {
      const { error: termErr } = await db.from("terms").insert(
        result.terms.map((t) => ({
          deal_id: dealId,
          kind: t.kind,
          description: t.description,
          quote: t.quote,
          source_message_id: redacted[t.sourceMessageIndex].id,
          status: t.status,
          amount: t.amount ?? null,
          updated_by: "ai",
        }))
      );
      if (termErr) throw new Error(termErr.message);
    }

    return NextResponse.json({
      dealId,
      messageCount: redacted.length,
      termCount: result.terms.length,
      droppedByQuoteCheck: result.droppedByQuoteCheck,
      model: result.model,
    });
  } catch (e) {
    // remove a half-saved deal; messages and terms go with it (on delete cascade)
    if (dealId) await db.from("deals").delete().eq("id", dealId);
    if (e instanceof IlmuError && e.isBilling) {
      return NextResponse.json(
        { error: "The AI quota or credit is used up, so this chat could not be read. Try again later." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
