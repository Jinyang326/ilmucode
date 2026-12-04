/**
 * Instagram provider (official API, Unified login).
 * API host is graph.facebook.com (INSTAGRAM_API_URL, default v26.0); the
 * Instagram account id replaces /me everywhere after login. Only the 20
 * newest messages of a conversation are readable, and message text is
 * requested ONLY for a conversation she said Yes to — never for a pending
 * or no conversation.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { open as openSecret } from "../secretBox";
import { upsertConversation } from "../ingest/consent";
import { appendToDeal, type AppendMessage } from "../ingest/appendToDeal";
import type { ConnectionRow } from "../ingest/syncAll";
import { brandKeywords } from "../brandSignals";
import { checkFirstMessage, prescreenEnabled } from "../ingest/prescreen";

export const INSTAGRAM_API_URL = process.env.INSTAGRAM_API_URL ?? "https://graph.facebook.com/v26.0";

type GraphError = { error?: { code?: number; message?: string } };

export class GraphApiError extends Error {
  constructor(
    message: string,
    readonly code: number | null
  ) {
    super(message);
    this.name = "GraphApiError";
  }

  /** code 190: the token is invalid or expired — the connection needs reconnecting. */
  get isTokenError(): boolean {
    return this.code === 190;
  }
}

async function graphGet<T>(path: string, params: Record<string, string>, token: string): Promise<T> {
  const url = new URL(`${INSTAGRAM_API_URL}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("access_token", token);
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json().catch(() => null)) as (T & GraphError) | null;
  if (!res.ok) {
    const err = data?.error;
    throw new GraphApiError(
      `graph ${path} HTTP ${res.status}${err?.code ? ` (${err.code})` : ""}: ${err?.message ?? "no error body"}`,
      err?.code ?? null
    );
  }
  return data as T;
}

/** The connection's token, opened from its sealed storage; null when unset. */
function connectionToken(connection: Pick<ConnectionRow, "token_encrypted">): string {
  if (!connection.token_encrypted) throw new Error("the Instagram connection has no token");
  return openSecret(connection.token_encrypted);
}

export type InstagramSync = { newConversations: number; newMessages: number };

/**
 * Sync one Instagram connection: list conversations newest first, stop at
 * ones not updated since last_synced_at; new ones become pending consent
 * cards (only who/when is read); consented ones get their new messages
 * appended to the deal.
 */
export async function syncInstagram(db: SupabaseClient, connection: ConnectionRow): Promise<InstagramSync> {
  const token = connectionToken(connection);
  const { data: connectionRow } = await db
    .from("connections")
    .select("id, user_id")
    .eq("id", connection.id)
    .maybeSingle();
  const userId = connectionRow?.user_id as string;
  const lastSyncedAt = connection.last_synced_at ? new Date(connection.last_synced_at) : null;

  const out: InstagramSync = { newConversations: 0, newMessages: 0 };
  // the optional first-message check, only if she turned it on
  const prescreen = userId ? await prescreenEnabled(db, userId) : false;

  try {
    let conversations: { id: string; updated_time: string }[] = [];
    try {
      const r = await graphGet<{ data: { id: string; updated_time: string }[] }>(
        `/${connection.external_account_id}/conversations`,
        { platform: "instagram", fields: "id,updated_time" },
        token
      );
      conversations = r.data ?? [];
    } catch (e) {
      if (e instanceof GraphApiError && e.isTokenError) throw e;
      // some versions reject the platform param — retry once without it
      const r = await graphGet<{ data: { id: string; updated_time: string }[] }>(
        `/${connection.external_account_id}/conversations`,
        { fields: "id,updated_time" },
        token
      );
      conversations = r.data ?? [];
    }

    for (const conversation of conversations) {
      const updated = new Date(conversation.updated_time.replace("+0000", "Z"));
      if (lastSyncedAt && updated <= lastSyncedAt) break; // newest first: nothing older is new
      const added = await syncOneConversation(
        db,
        connection,
        userId,
        conversation.id,
        updated,
        prescreen
      );
      if (added.isNew) out.newConversations += 1;
      out.newMessages += added.newMessages;
    }

    await db.from("connections").update({ last_synced_at: new Date().toISOString() }).eq("id", connection.id);
    return out;
  } catch (e) {
    if (e instanceof GraphApiError && e.isTokenError) {
      // 190: mark the connection error so the inbox can show "Reconnect Instagram"
      await db.from("connections").update({ status: "error" }).eq("id", connection.id);
    }
    throw e;
  }
}

/**
 * Handle one conversation from the list. Returns whether it is brand new
 * (a pending card was created) and how many messages were appended when it
 * was already consented.
 * - new: read ONLY the newest message's from/to/created_time, then the
 *   sender's profile — never message text
 * - consented yes: its new messages are appended to the deal
 */
async function syncOneConversation(
  db: SupabaseClient,
  connection: ConnectionRow,
  userId: string,
  conversationId: string,
  lastMessageAt: Date,
  prescreen = false
): Promise<{ isNew: boolean; newMessages: number }> {
  const { data: existing } = await db
    .from("conversations")
    .select("id, consent, deal_id, external_id")
    .eq("connection_id", connection.id)
    .eq("external_id", conversationId)
    .maybeSingle();

  if (!existing) {
    await createPendingConversation(db, connection, userId, conversationId, lastMessageAt, prescreen);
    return { isNew: true, newMessages: 0 };
  }

  let newMessages = 0;
  if (existing.consent === "yes" && existing.deal_id) {
    const messages = await loadInstagramHistory(db, {
      connectionId: connection.id,
      token: connection.token_encrypted,
      igAccountId: connection.external_account_id,
      conversationExternalId: conversationId,
    });
    if (messages.length > 0) {
      const { data: conversationRow } = await db
        .from("conversations")
        .select("peer_name, peer_handle")
        .eq("id", existing.id)
        .maybeSingle();
      const names = [conversationRow?.peer_name, conversationRow?.peer_handle].filter(
        (n): n is string => typeof n === "string" && n.length > 0
      );
      const r = await appendToDeal(db, {
        dealId: existing.deal_id as string,
        ownerId: userId,
        messages,
        names,
        source: { kind: "chat", ref: existing.id as string },
      });
      newMessages = r.added;
    }
  }
  await db
    .from("conversations")
    .update({ last_message_at: lastMessageAt.toISOString() })
    .eq("id", existing.id);
  return { isNew: false, newMessages };
}

/**
 * A new conversation: learn only WHO and WHEN. The newest message's
 * from/to/created_time give the other person's id; the user-profile endpoint
 * gives username, name and the follow flags. The message text field is never
 * requested.
 */
async function createPendingConversation(
  db: SupabaseClient,
  connection: ConnectionRow,
  userId: string,
  conversationId: string,
  lastMessageAt: Date,
  prescreen = false
): Promise<void> {
  const token = connectionToken(connection);

  // the conversation node with only the newest message's from/to/created_time
  const newest = await graphGet<{
    messages: { data: { id: string; from?: { id?: string; username?: string }; to?: { data: { id: string }[] }; created_time?: string }[] };
  }>(`/${conversationId}`, { fields: "messages.limit(1){from,to,created_time}" }, token);
  const message = (newest.messages?.data ?? [])[0];
  if (!message) return; // empty conversation: nothing to ask about

  // the peer is whoever is NOT her account: from when the newest message is
  // the other person's, otherwise the first to-recipient that is not her
  const herAccount = connection.external_account_id;
  const peerId =
    message.from?.id && message.from.id !== herAccount
      ? message.from.id
      : (message.to?.data ?? []).map((t) => t.id).find((id) => id !== herAccount);
  if (!peerId) return;
  const peerUsername = message.from?.id === peerId ? message.from?.username : undefined;

  let profile: {
    username?: string;
    name?: string;
    is_user_follow_business?: boolean;
    is_business_follow_user?: boolean;
    is_verified_user?: boolean;
    follower_count?: number;
  } = {};
  try {
    profile = await graphGet<typeof profile>(`/${peerId}`, {
      fields: "username,name,is_user_follow_business,is_business_follow_user,is_verified_user,follower_count",
    }, token);
  } catch {
    // a profile can be unreadable (blocked, no consent); the card still shows
  }

  // brand signals: business discovery answers only for a business or creator
  // account, and brings its public bio; a personal account simply fails it
  const handle = profile.username ?? peerUsername ?? null;
  let professional: boolean | null = null;
  let bio: string | undefined;
  let discoveredFollowers: number | undefined;
  if (handle && /^[A-Za-z0-9._]{1,30}$/.test(handle)) {
    try {
      const d = await graphGet<{ business_discovery?: { biography?: string; followers_count?: number; name?: string } }>(
        `/${herAccount}`,
        { fields: `business_discovery.username(${handle}){biography,followers_count,name}` },
        token
      );
      professional = Boolean(d.business_discovery);
      bio = d.business_discovery?.biography;
      discoveredFollowers = d.business_discovery?.followers_count;
    } catch (e) {
      if (e instanceof GraphApiError && e.isTokenError) throw e;
      professional = false;
    }
  }

  // the optional first-message check: the other person's newest message only
  let check: { work: boolean; why: string } | null = null;
  if (prescreen) {
    try {
      const r = await graphGet<{ messages: { data: { from?: { id?: string }; message?: string }[] } }>(
        `/${conversationId}`,
        { fields: "messages.limit(5){from,message}" },
        token
      );
      const theirs = (r.messages?.data ?? []).find((m) => m.from?.id === peerId && typeof m.message === "string");
      if (theirs?.message) {
        check = await checkFirstMessage(theirs.message, [profile.name, handle].filter((n): n is string => Boolean(n)));
      }
    } catch (e) {
      if (e instanceof GraphApiError && e.isTokenError) throw e;
    }
  }

  await upsertConversation(db, {
    userId,
    connectionId: connection.id,
    externalId: conversationId,
    peerName: profile.name ?? null,
    peerHandle: handle,
    peerFollows: profile.is_user_follow_business ?? null,
    followsPeer: profile.is_business_follow_user ?? null,
    lastMessageAt,
    peerVerified: profile.is_verified_user ?? null,
    peerFollowers: profile.follower_count ?? discoveredFollowers ?? null,
    peerProfessional: professional,
    peerKeywords: brandKeywords(profile.name, handle, bio),
    prescreenWork: check?.work ?? null,
    prescreenReason: check?.why ?? null,
  });
}

/**
 * The history loader for a Yes decision and for the sync of a consented
 * conversation: the conversation's messages (id, created_time, from,
 * message; only the 20 newest are readable), her account's messages marked
 * creator, the rest client.
 */
export async function loadInstagramHistory(
  db: SupabaseClient,
  input: {
    connectionId: string;
    token: string | null;
    igAccountId: string;
    conversationExternalId: string;
  }
): Promise<AppendMessage[]> {
  if (!input.token) return [];
  const token = openSecret(input.token);
  const r = await graphGet<{
    messages: { data: { id: string; created_time: string; from?: { id?: string }; message?: string }[] };
  }>(`/${input.conversationExternalId}`, { fields: "messages.limit(20){id,created_time,from,message}" }, token);
  const data = r.messages?.data ?? [];
  // limit(20): Meta serves only the 20 newest messages; asking for more (the
  // default page is 25) can fail the whole request.
  // newest first from the API; the deal keeps chronological order
  return data
    .filter((m) => typeof m.message === "string")
    .map((m) => ({
      externalId: m.id,
      sender: m.from?.id === input.igAccountId ? ("creator" as const) : ("client" as const),
      sentAt: new Date(m.created_time.replace("+0000", "Z")),
      body: m.message as string,
    }))
    .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
}
