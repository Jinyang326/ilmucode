import { NextRequest, NextResponse } from "next/server";
import { parseWhatsApp } from "@/lib/chatImport";
import { redactMessages } from "@/lib/redact";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "@/lib/ilmu";
import { supabaseAdmin } from "@/lib/supabase";

// long chats are read in several model calls; 300 s is the Vercel Hobby limit
export const maxDuration = 300;

type ImportBody = {
  clientName: string;
  appSource: "whatsapp" | "instagram" | "xiaohongshu" | "paste";
  creatorName?: string;
  chatText?: string;
  isDemo?: boolean;
};

/**
 * POST /api/import
 * Body: { clientName, appSource, creatorName?, chatText, isDemo? }
 * Flow: parse -> redact (code) -> ILMU extraction (one call) -> quote check
 * (code) -> store deal/messages/terms. Every stored term cites a real message.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as ImportBody;
    if (!body.clientName || !body.appSource || !body.chatText) {
      return NextResponse.json({ error: "clientName, appSource and chatText are required" }, { status: 400 });
    }

    const { messages } = parseWhatsApp(body.chatText, body.creatorName ?? "Me");
    if (messages.length === 0) {
      return NextResponse.json({ error: "no messages parsed — check the export format" }, { status: 400 });
    }
    if (messages.length > 500) {
      return NextResponse.json({ error: "chat too long; split into chunks of 500 messages" }, { status: 400 });
    }

    // redaction before the AI sees anything
    const redacted = redactMessages(messages);

    const db = supabaseAdmin();
    const { data: deal, error: dealErr } = await db
      .from("deals")
      .insert({
        client_name: body.clientName,
        app_source: body.appSource,
        is_demo: body.isDemo ?? false,
      })
      .select()
      .single();
    if (dealErr) throw new Error(dealErr.message);

    const { data: stored, error: msgErr } = await db
      .from("messages")
      .insert(
        redacted.map((m) => ({
          deal_id: deal.id,
          sender: m.sender,
          sent_at: m.sentAt.toISOString(),
          body: m.body,
        }))
      )
      .select("id");
    if (msgErr) throw new Error(msgErr.message);

    const ledgerMessages: LedgerMessage[] = redacted.map((m, i) => ({
      index: i,
      sender: m.sender,
      body: m.body,
    }));

    const cfg = getIlmuConfig();
    const result = await extractTerms(cfg, ledgerMessages);

    const { error: termErr } = await db.from("terms").insert(
      result.terms.map((t) => ({
        deal_id: deal.id,
        kind: t.kind,
        description: t.description,
        quote: t.quote,
        source_message_id: stored[t.sourceMessageIndex]?.id ?? stored[0].id,
        status: t.status,
        amount: t.amount ?? null,
        updated_by: "ai",
      }))
    );
    if (termErr) throw new Error(termErr.message);

    return NextResponse.json({
      dealId: deal.id,
      messageCount: redacted.length,
      termCount: result.terms.length,
      droppedByQuoteCheck: result.droppedByQuoteCheck,
      model: result.model,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
