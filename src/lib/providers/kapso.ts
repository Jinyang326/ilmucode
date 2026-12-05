/**
 * Kapso Coexistence client: setup links for WhatsApp Business, webhook
 * signature verification, and the message history loader for a Yes decision.
 * API host KAPSO_API_URL (default https://api.kapso.ai), auth X-API-Key.
 * Message text is only ever requested for a consented conversation.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppendMessage } from "../ingest/appendToDeal";

export const KAPSO_API_URL = process.env.KAPSO_API_URL ?? "https://api.kapso.ai";

function apiKey(): string {
  const key = process.env.KAPSO_API_KEY;
  if (!key) throw new Error("KAPSO_API_KEY is not set");
  return key;
}

async function kapsoGet<T>(path: string): Promise<T | null> {
  const res = await fetch(`${KAPSO_API_URL}/${path}`, {
    headers: { "X-API-Key": apiKey() },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  return (await res.json().catch(() => null)) as T | null;
}

/** Create (or reuse) the Kapso customer for one app user and return a coexistence setup link URL. */
export async function createWhatsAppSetupLink(userId: string): Promise<string> {
  const baseUrl = process.env.APP_BASE_URL;
  if (!baseUrl) throw new Error("APP_BASE_URL is not set");

  // reuse the customer we created before (provider_customer_id on the
  // connection), else create one keyed by the user id
  let customerId: string | null = null;
  const listRes = await fetch(`${KAPSO_API_URL}/platform/v1/customers?limit=100`, {
    headers: { "X-API-Key": apiKey() },
    signal: AbortSignal.timeout(20_000),
  });
  if (listRes.ok) {
    const list = (await listRes.json().catch(() => null)) as
      | { data?: { id: string; external_customer_id?: string | null }[] }
      | null;
    customerId = list?.data?.find((c) => c.external_customer_id === userId)?.id ?? null;
  }
  if (!customerId) {
    const res = await fetch(`${KAPSO_API_URL}/platform/v1/customers`, {
      method: "POST",
      headers: { "X-API-Key": apiKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ customer: { name: "BriefCheck creator", external_customer_id: userId } }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => null)) as { data?: { id?: string } } | null;
    if (!res.ok || !data?.data?.id) throw new Error(`kapso customer create failed: HTTP ${res.status}`);
    customerId = data.data.id;
  }

  const linkRes = await fetch(`${KAPSO_API_URL}/platform/v1/customers/${customerId}/setup_links`, {
    method: "POST",
    headers: { "X-API-Key": apiKey(), "Content-Type": "application/json" },
    body: JSON.stringify({
      setup_link: {
        allowed_connection_types: ["coexistence"],
        success_redirect_url: `${baseUrl}/?connected=whatsapp`,
        failure_redirect_url: `${baseUrl}/?connect_failed=whatsapp`,
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const link = (await linkRes.json().catch(() => null)) as { data?: { id?: string; url?: string } } | null;
  if (!linkRes.ok || !link?.data?.url) throw new Error(`kapso setup link failed: HTTP ${linkRes.status}`);
  return link.data.url;
}

/**
 * The shared connection step for a WhatsApp phone number: store the
 * whatsapp_business connection for the user whose Kapso customer matches,
 * then make sure the per-number message webhook exists. Both the webhook
 * (whatsapp.phone_number.created) and the connect route (repair for a number
 * connected before the webhook was live) run exactly this.
 */
export async function connectPhoneNumber(
  db: SupabaseClient,
  phoneNumberId: string,
  kapsoCustomerId: string
): Promise<void> {
  const { data: existing } = await db
    .from("connections")
    .select("id, status")
    .eq("provider", "whatsapp_business")
    .eq("external_account_id", phoneNumberId)
    .maybeSingle();
  if (existing) {
    // re-run repairs the message webhook even when the connection is known;
    // a revoked row is NOT reactivated here (a disconnect is a choice — the
    // webhook must not quietly undo it). Only the connect route reactivates.
    if (existing.status === "revoked") return;
    await ensureMessageWebhook(phoneNumberId);
    return;
  }

  // the Kapso customer id maps to our user through provider_customer_id,
  // which the connect route stored on a placeholder connection
  const { data: byCustomer } = await db
    .from("connections")
    .select("id, user_id")
    .eq("provider_customer_id", kapsoCustomerId)
    .maybeSingle();
  if (byCustomer) {
    await db
      .from("connections")
      .update({ external_account_id: phoneNumberId, status: "active" })
      .eq("id", byCustomer.id);
    await ensureMessageWebhook(phoneNumberId);
    return;
  }
  // no placeholder: look the Kapso customer up to find our user id
  // (external_customer_id = our user id)
  const list = await kapsoGet<{ data?: { id: string; external_customer_id?: string | null }[] }>(
    "platform/v1/customers?limit=100"
  );
  const userId = list?.data?.find((c) => c.id === kapsoCustomerId)?.external_customer_id;
  if (!userId) return;
  const { error } = await db.from("connections").insert({
    user_id: userId,
    provider: "whatsapp_business",
    external_account_id: phoneNumberId,
    provider_customer_id: kapsoCustomerId,
    status: "active",
  });
  if (error) throw new Error(error.message);
  await ensureMessageWebhook(phoneNumberId);
}

/** Find the Kapso customer for one app user (by external_customer_id); null when none. */
export async function findKapsoCustomer(userId: string): Promise<string | null> {
  const list = await kapsoGet<{ data?: { id: string; external_customer_id?: string | null }[] }>(
    "platform/v1/customers?limit=100"
  );
  return list?.data?.find((c) => c.external_customer_id === userId)?.id ?? null;
}

/**
 * A WhatsApp number the customer already connected in Kapso (before our
 * webhook was live), or null. The most recent number wins when there are
 * several: the list is "most recent first".
 */
export async function findCustomerPhoneNumber(customerId: string): Promise<string | null> {
  const list = await kapsoGet<{ data?: { phone_number_id?: string }[] }>(
    `platform/v1/whatsapp/phone_numbers?customer_id=${encodeURIComponent(customerId)}`
  );
  return list?.data?.find((n) => n.phone_number_id)?.phone_number_id ?? null;
}

/** Timing-safe check of the X-Webhook-Signature header (hex HMAC-SHA256 of the raw body). */
export function verifyWebhookSignature(rawBody: string, header: string | null): boolean {
  const secret = process.env.KAPSO_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(header, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Message events are only delivered to a per-number webhook, which the
 * project webhook (phone_number.created) is not. Make sure one exists for
 * this number pointing at our receiver; the same KAPSO_WEBHOOK_SECRET
 * verifies both. Idempotent: a list first, skip when the url already exists.
 */
export async function ensureMessageWebhook(phoneNumberId: string): Promise<void> {
  const baseUrl = process.env.APP_BASE_URL;
  if (!baseUrl) throw new Error("APP_BASE_URL is not set");
  const ourUrl = `${baseUrl}/api/webhooks/kapso`;
  const path = `${KAPSO_API_URL}/platform/v1/whatsapp/phone_numbers/${phoneNumberId}/webhooks`;

  const listRes = await fetch(path, {
    headers: { "X-API-Key": apiKey() },
    signal: AbortSignal.timeout(20_000),
  });
  if (listRes.ok) {
    const list = (await listRes.json().catch(() => null)) as { data?: { url?: string }[] } | null;
    if (list?.data?.some((w) => w.url === ourUrl)) return;
  }

  const res = await fetch(path, {
    method: "POST",
    headers: { "X-API-Key": apiKey(), "Content-Type": "application/json" },
    body: JSON.stringify({
      whatsapp_webhook: {
        kind: "kapso",
        url: ourUrl,
        secret_key: process.env.KAPSO_WEBHOOK_SECRET,
        events: ["whatsapp.message.received", "whatsapp.message.sent"],
        active: true,
        buffer_enabled: false,
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`kapso webhook create failed: HTTP ${res.status}`);
}

export type KapsoWebhookEvent = {
  event: string;
  payload: Record<string, unknown>;
};

/** A Kapso webhook body: either one event payload or a batch envelope. */
export function parseWebhookEvents(eventName: string | null, body: unknown): KapsoWebhookEvent[] {
  if (!eventName) return [];
  if (
    body &&
    typeof body === "object" &&
    "batch" in body &&
    Array.isArray((body as { data?: unknown }).data)
  ) {
    const batch = body as unknown as { data: unknown[] };
    return batch.data.map((payload) => ({
      event: eventName,
      payload: (payload ?? {}) as Record<string, unknown>,
    }));
  }
  return [{ event: eventName, payload: (body ?? {}) as Record<string, unknown> }];
}

/** Message text where Kapso puts it: text.body, or the kapso.content fallback. */
export function messageText(message: Record<string, unknown>): string | null {
  const text = message.text as { body?: string } | undefined;
  if (typeof text?.body === "string" && text.body) return text.body;
  const kapso = message.kapso as { content?: string } | undefined;
  return typeof kapso?.content === "string" && kapso.content ? kapso.content : null;
}

/**
 * The history loader for a Yes decision: page through the conversation's
 * messages (at most 300), inbound = client, outbound = creator. The messages
 * endpoint answers only what the fields param asks for, so Kapso extensions
 * come back only with fields=kapso(direction,content).
 */
export async function loadWhatsAppHistory(input: {
  phoneNumberId: string;
  providerConversationId: string;
}): Promise<AppendMessage[]> {
  const out: AppendMessage[] = [];
  let after: string | null = null;
  for (let page = 0; page < 3; page++) {
    const url = new URL(
      `${KAPSO_API_URL}/meta/whatsapp/v24.0/${input.phoneNumberId}/messages`
    );
    url.searchParams.set("conversation_id", input.providerConversationId);
    url.searchParams.set("limit", "100");
    url.searchParams.set("fields", "kapso(direction,content)");
    if (after) url.searchParams.set("after", after);
    const res = await fetch(url, {
      headers: { "X-API-Key": apiKey() },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`kapso messages failed: HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: {
        id: string;
        timestamp: string;
        text?: { body?: string };
        kapso?: { direction?: string; content?: string };
      }[];
      paging?: { cursors?: { after?: string } };
    };
    for (const m of data.data ?? []) {
      const body = m.text?.body ?? m.kapso?.content;
      if (!body) continue;
      out.push({
        externalId: m.id,
        sender: m.kapso?.direction === "outbound" ? "creator" : "client",
        sentAt: new Date(Number(m.timestamp) * 1000),
        body,
      });
    }
    after = data.paging?.cursors?.after ?? null;
    if (!after) break;
  }
  return out.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
}
