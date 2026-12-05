/**
 * The shared sync loop: every active connection is synced through its
 * provider (instagram for now), at most once per 60 s per connection.
 * Per-connection results carry counts and error text only — never chat text.
 *
 * WeChat is exempt from the 60 s throttle: its getupdates poll is capped at
 * 8 s and only new items cost anything, so skipping it would hide a note she
 * just sent (the inbox's own sync on open stamps last_synced_at even when
 * nothing is new, and "Sync now" inside the next minute would then be a
 * silent no-op).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { syncInstagram } from "../providers/instagram";
import { syncWeChat } from "../providers/wechat";

export type ConnectionRow = {
  id: string;
  user_id: string;
  provider: string;
  display_name: string | null;
  external_account_id: string;
  token_encrypted: string | null;
  sync_cursor: string | null;
  last_synced_at: string | null;
};

export type SyncResult = {
  provider: string;
  ok: boolean;
  newConversations?: number;
  newMessages?: number;
  newItems?: number;
  error?: string;
};

const MIN_SYNC_INTERVAL_MS = 60_000;

export async function syncAll(db: SupabaseClient, connections: ConnectionRow[]): Promise<SyncResult[]> {
  const results: SyncResult[] = [];
  for (const connection of connections) {
    const last = connection.last_synced_at ? new Date(connection.last_synced_at).getTime() : 0;
    // WeChat is never throttled (see the file comment); the others wait 60 s
    if (connection.provider !== "wechat" && Date.now() - last < MIN_SYNC_INTERVAL_MS) {
      results.push({ provider: connection.provider, ok: true });
      continue;
    }
    try {
      if (connection.provider === "instagram") {
        const r = await syncInstagram(db, connection);
        results.push({
          provider: connection.provider,
          ok: true,
          newConversations: r.newConversations,
          newMessages: r.newMessages,
        });
      } else if (connection.provider === "wechat") {
        const r = await syncWeChat(db, connection);
        results.push({ provider: connection.provider, ok: true, newItems: r.newItems });
      } else {
        // whatsapp_business syncs through webhooks, not polling
        results.push({ provider: connection.provider, ok: true });
      }
    } catch (e) {
      results.push({ provider: connection.provider, ok: false, error: (e as Error).message });
    }
  }
  return results;
}
