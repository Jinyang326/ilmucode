/**
 * Kapso webhook event handling: creates the connection when her phone number
 * is connected, upserts conversations as pending (who/when only, text
 * dropped — unless she turned on the first-message check, which keeps only
 * its yes/no answer), and appends live messages to consented deals. Coexistence
 * backfill and her own phone replies arrive the same way.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertConversation } from "../ingest/consent";
import { appendToDeal, type AppendMessage } from "../ingest/appendToDeal";
import { connectPhoneNumber, loadWhatsAppHistory, messageText, type KapsoWebhookEvent } from "./kapso";
import { brandKeywords } from "../brandSignals";
import { checkFirstMessage, prescreenEnabled } from "../ingest/prescreen";

/** A pending card is created only for messages from the last 30 days; older backfill is ignored. */
const BACKFILL_WINDOW_MS = 30 * 24 * 60 * 60_000;

type ConnectionRow = {
  id: string;
  user_id: string;
  provider: string;
  external_account_id: string;
  token_encrypted: string | null;
  provider_customer_id: string | null;
  sync_cursor: string | null;
  last_synced_at: string | null;
};

type ConversationRow = {
  id: string;
  user_id: string;
  connection_id: string;
  external_id: string;
  consent: string;
  deal_id: string | null;
  peer_name: string | null;
  peer_handle: string | null;
  provider_conversation_id: string | null;
};

/** whatsapp.phone_number.created: the shared connection step, same as the connect route. */
async function onPhoneNumberCreated(db: SupabaseClient, payload: Record<string, unknown>): Promise<void> {
  const phoneNumberId = String(payload.phone_number_id ?? "");
  const kapsoCustomerId = ((payload.customer as { id?: string } | undefined)?.id ?? "").toString();
  if (!phoneNumberId || !kapsoCustomerId) return;
  await connectPhoneNumber(db, phoneNumberId, kapsoCustomerId);
}

/** Message events: a pending conversation's text is never stored (the optional check keeps only its answer). */
async function onMessageEvent(
  db: SupabaseClient,
  event: KapsoWebhookEvent,
  payload: Record<string, unknown>
): Promise<void> {
  const phoneNumberId = String(payload.phone_number_id ?? "");
  const conversation = (payload.conversation ?? {}) as {
    id?: string;
    phone_number?: string;
    contact_name?: string;
  };
  const message = (payload.message ?? {}) as {
    id?: string;
    timestamp?: string;
    kapso?: { origin?: string; direction?: string };
  };
  if (!phoneNumberId || !conversation.id || !conversation.phone_number) return;

  const { data: connection } = await db
    .from("connections")
    .select("id, user_id, external_account_id, status")
    .eq("provider", "whatsapp_business")
    .eq("external_account_id", phoneNumberId)
    .maybeSingle();
  if (!connection) return;
  // a disconnected (revoked) or errored connection reads nothing: no card,
  // no message stored. A fresh connect re-activates the row first.
  if (connection.status !== "active") return;

  // external_id is the peer's phone number (stable); the Kapso conversation
  // id can change over time, so it is refreshed on every event
  await db
    .from("conversations")
    .update({ provider_conversation_id: conversation.id })
    .eq("connection_id", connection.id)
    .eq("external_id", conversation.phone_number);

  const { data: existing } = await db
    .from("conversations")
    .select("id, consent, deal_id, peer_name, peer_handle, provider_conversation_id")
    .eq("connection_id", connection.id)
    .eq("external_id", conversation.phone_number)
    .maybeSingle();

  if (!existing) {
    // coexistence backfill can replay months of history: only a message from
    // the last 30 days becomes a pending card
    const ts = message.timestamp ? Number(message.timestamp) * 1000 : Date.now();
    if (Date.now() - ts > BACKFILL_WINDOW_MS) return;
    // the optional first-message check (only if she turned it on): their
    // message only, masked, answer kept, text dropped
    let check: { work: boolean; why: string } | null = null;
    if (event.event !== "whatsapp.message.sent" && (await prescreenEnabled(db, connection.user_id))) {
      const text = messageText(message);
      if (text) check = await checkFirstMessage(text, [conversation.contact_name ?? ""].filter(Boolean));
    }
    await upsertConversation(db, {
      userId: connection.user_id,
      connectionId: connection.id,
      externalId: conversation.phone_number,
      peerName: conversation.contact_name ?? null,
      peerHandle: conversation.phone_number,
      lastMessageAt: new Date(ts),
      peerKeywords: brandKeywords(conversation.contact_name),
      prescreenWork: check?.work ?? null,
      prescreenReason: check?.why ?? null,
    });
    // update the Kapso conversation id for the row just created
    await db
      .from("conversations")
      .update({ provider_conversation_id: conversation.id })
      .eq("connection_id", connection.id)
      .eq("external_id", conversation.phone_number);
    return; // pending: the text is dropped
  }

  // a known conversation keeps its card's clock current on every event
  await db
    .from("conversations")
    .update({ last_message_at: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date() })
    .eq("id", existing.id);

  if (existing.consent !== "yes" || !existing.deal_id) return; // pending or no: drop

  const text = messageText(message);
  if (!message.id || !text) return;
  const sent: AppendMessage = {
    externalId: message.id,
    // sent events are hers, including her own replies from the phone
    // (origin business_app in coexistence)
    sender: event.event === "whatsapp.message.sent" ? "creator" : "client",
    sentAt: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date(),
    body: text,
  };
  const names = [existing.peer_name, existing.peer_handle].filter(
    (n): n is string => typeof n === "string" && n.length > 0
  );
  await appendToDeal(db, {
    dealId: existing.deal_id,
    ownerId: (connection as { user_id: string }).user_id,
    messages: [sent],
    names,
    source: { kind: "chat", ref: existing.id },
  });
}

/** Handle one verified webhook event. Never throws on unknown events. */
export async function handleKapsoEvent(db: SupabaseClient, event: KapsoWebhookEvent): Promise<void> {
  if (event.event === "whatsapp.phone_number.created") {
    await onPhoneNumberCreated(db, event.payload);
    return;
  }
  if (event.event === "whatsapp.message.received" || event.event === "whatsapp.message.sent") {
    await onMessageEvent(db, event, event.payload);
  }
}

/** The history loader for a whatsapp_business conversation, for a Yes decision. */
export async function loadWhatsAppHistoryFor(
  db: SupabaseClient,
  connection: Pick<ConnectionRow, "external_account_id">,
  conversation: Pick<ConversationRow, "provider_conversation_id">
): Promise<AppendMessage[]> {
  if (!conversation.provider_conversation_id) return [];
  return loadWhatsAppHistory({
    phoneNumberId: connection.external_account_id,
    providerConversationId: conversation.provider_conversation_id,
  });
}
