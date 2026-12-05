import { NextRequest, NextResponse } from "next/server";

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { AlreadyDecidedError, decide, NotFoundError } from "@/lib/ingest/consent";
import { loadInstagramHistory } from "@/lib/providers/instagram";
import { loadWhatsAppHistoryFor } from "@/lib/providers/kapsoEvents";

// the Yes import runs the ILMU extraction, which needs the full Vercel Hobby budget
export const maxDuration = 300;

/** The app names the 409 speaks in, not the provider keys. */
const APP_NAME: Record<string, string> = {
  instagram: "Instagram",
  whatsapp_business: "WhatsApp Business",
  wechat: "WeChat",
};

/**
 * POST /api/inbox/decide — signed-in creators only.
 * Body: { conversationId, decision: "yes" | "no", dealId?, newDealName? }.
 * A yes goes into the campaign she picked: dealId (one of hers) or a new
 * campaign named newDealName. The inbox stays open; nothing navigates.
 * The history loader is picked by the connection's provider, so a Yes reads
 * that chat through its own provider code and nothing else.
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to decide." }, { status: 401 });
  }

  let body: { conversationId?: string; decision?: string; dealId?: string; newDealName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (!body.conversationId || (body.decision !== "yes" && body.decision !== "no")) {
    return NextResponse.json({ error: "conversationId and decision (yes|no) are required" }, { status: 400 });
  }

  try {
    const db = supabaseAdmin();
    const { data: conversation } = await db
      .from("conversations")
      .select("id, user_id, connection_id, external_id, provider_conversation_id")
      .eq("id", body.conversationId)
      .maybeSingle();
    if (!conversation || conversation.user_id !== userId) {
      return NextResponse.json({ error: "conversation not found" }, { status: 404 });
    }
    const { data: connection } = await db
      .from("connections")
      .select("id, user_id, provider, external_account_id, token_encrypted, status")
      .eq("id", conversation.connection_id)
      .maybeSingle();
    if (!connection || connection.user_id !== userId) {
      return NextResponse.json({ error: "conversation not found" }, { status: 404 });
    }
    // a disconnected (revoked) or errored connection: the history cannot be
    // read until she reconnects, so the card never reaches the decision
    if (connection.status !== "active") {
      return NextResponse.json({ error: `Reconnect ${APP_NAME[connection.provider] ?? connection.provider} first.` }, { status: 409 });
    }

    const result = await decide(db, userId, body.conversationId, body.decision, {
      existingDealId: typeof body.dealId === "string" && body.dealId ? body.dealId : undefined,
      newDealName: typeof body.newDealName === "string" ? body.newDealName.slice(0, 120) : undefined,
      loadHistory: async () => {
        if (connection.provider === "instagram") {
          return loadInstagramHistory(db, {
            connectionId: connection.id,
            token: connection.token_encrypted as string | null,
            igAccountId: connection.external_account_id,
            conversationExternalId: conversation.external_id as string,
          });
        }
        if (connection.provider === "whatsapp_business") {
          return loadWhatsAppHistoryFor(db, connection, conversation);
        }
        // wechat arrives in a later commit
        return [];
      },
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof NotFoundError) {
      return NextResponse.json({ error: e.message }, { status: 404 });
    }
    if (e instanceof AlreadyDecidedError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
