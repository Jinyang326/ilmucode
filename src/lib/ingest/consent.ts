/**
 * Conversation state for the consent cards: a new external conversation is
 * noticed as (who, when) only, shown once, and read only after a Yes.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { appendToDeal, type AppendMessage } from "./appendToDeal";

export type UpsertInput = {
  userId: string;
  connectionId: string;
  externalId: string;
  peerName?: string | null;
  peerHandle?: string | null;
  peerFollows?: boolean | null;
  followsPeer?: boolean | null;
  lastMessageAt?: Date | null;
  /** brand signals (migration 0007); set only when known */
  peerVerified?: boolean | null;
  peerFollowers?: number | null;
  peerProfessional?: boolean | null;
  peerKeywords?: string[] | null;
  prescreenWork?: boolean | null;
  prescreenReason?: string | null;
};

/**
 * Create the conversation as pending exactly once per (connection_id,
 * external_id); later calls only refresh who/when. The payload deliberately
 * holds no consent value: a new row gets the column default 'pending', and
 * an existing row keeps the decision it already has.
 */
export async function upsertConversation(db: SupabaseClient, input: UpsertInput): Promise<string> {
  const patch: Record<string, unknown> = {};
  if (input.peerName != null) patch.peer_name = input.peerName;
  if (input.peerHandle != null) patch.peer_handle = input.peerHandle;
  if (input.peerFollows != null) patch.peer_follows = input.peerFollows;
  if (input.followsPeer != null) patch.follows_peer = input.followsPeer;
  if (input.lastMessageAt != null) patch.last_message_at = input.lastMessageAt.toISOString();
  if (input.peerVerified != null) patch.peer_verified = input.peerVerified;
  if (input.peerFollowers != null) patch.peer_followers = input.peerFollowers;
  if (input.peerProfessional != null) patch.peer_professional = input.peerProfessional;
  if (input.peerKeywords != null) patch.peer_keywords = input.peerKeywords;
  if (input.prescreenWork != null) patch.prescreen_work = input.prescreenWork;
  if (input.prescreenReason != null) patch.prescreen_reason = input.prescreenReason;

  const { data, error } = await db
    .from("conversations")
    .upsert(
      {
        user_id: input.userId,
        connection_id: input.connectionId,
        external_id: input.externalId,
        ...patch,
      },
      { onConflict: "connection_id,external_id" }
    )
    .select("id");
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0];
  if (!row) throw new Error("conversation upsert returned no row");
  return row.id as string;
}

export type DecideOptions = {
  /** Loads the recent history of the conversation into the deal (only called for yes). */
  loadHistory: () => Promise<AppendMessage[]>;
  /** Yes into a campaign she already has (must be hers). */
  existingDealId?: string;
  /** Yes into a new campaign with this name (default: the person's name or handle). */
  newDealName?: string;
};

/**
 * Record her answer on the consent card.
 * Each person is asked once: an answered conversation throws AlreadyDecidedError.
 * - no: mark the conversation; its content is never read or stored
 * - yes: file it into the campaign she picked (an existing one of hers, or a
 *   new one with the name she typed), link it, import the recent history
 * A conversation that belongs to another user looks like a 404.
 */
export async function decide(
  db: SupabaseClient,
  userId: string,
  conversationId: string,
  decision: "yes" | "no",
  opts: DecideOptions
): Promise<{ dealId?: string; added: number }> {
  const { data: conversation } = await db
    .from("conversations")
    .select("id, user_id, connection_id, peer_name, peer_handle, consent, deal_id")
    .eq("id", conversationId)
    .maybeSingle();
  if (!conversation || conversation.user_id !== userId) {
    throw new NotFoundError("conversation not found");
  }
  // each person is asked once: a conversation already answered yes or no
  // is never decided again (a failed Yes goes back to pending, so it can)
  if (conversation.consent === "yes" || conversation.consent === "no") {
    throw new AlreadyDecidedError(`this conversation was already answered (${conversation.consent})`);
  }

  if (decision === "no") {
    await db.from("conversations").update({ consent: "no" }).eq("id", conversationId);
    return { added: 0 };
  }

  // yes
  let dealId = (conversation.deal_id as string | null) ?? null;
  if (!dealId) {
    const { data: connection } = await db
      .from("connections")
      .select("provider")
      .eq("id", conversation.connection_id)
      .maybeSingle();
    const appSource =
      (connection?.provider as string) === "instagram"
        ? "instagram"
        : (connection?.provider as string) === "whatsapp_business"
          ? "whatsapp"
          : "wechat";
    // she picked a campaign: an existing one of hers, or a new one she named
    let created = false;
    if (opts.existingDealId) {
      const { data: existing } = await db
        .from("deals")
        .select("id, owner_id")
        .eq("id", opts.existingDealId)
        .maybeSingle();
      if (!existing || existing.owner_id !== userId) throw new NotFoundError("campaign not found");
      dealId = existing.id as string;
    } else {
      const { data: deal, error: dealErr } = await db
        .from("deals")
        .insert({
          owner_id: userId,
          client_name:
            opts.newDealName?.trim() || conversation.peer_name || conversation.peer_handle || "Instagram contact",
          app_source: appSource,
          is_demo: false,
        })
        .select("id")
        .single();
      if (dealErr) throw new Error(dealErr.message);
      dealId = deal.id as string;
      created = true;
    }

    // link only when no deal is linked yet: a second Yes that raced us must
    // not leave two deals for one conversation
    const { data: linked } = await db
      .from("conversations")
      .update({ consent: "yes", deal_id: dealId })
      .eq("id", conversationId)
      .is("deal_id", null)
      .select("id");
    if (!linked || linked.length === 0) {
      // another request already linked a deal: drop ours (never an existing
      // campaign of hers), use theirs
      if (created) await db.from("deals").delete().eq("id", dealId);
      const { data: reread } = await db
        .from("conversations")
        .select("deal_id")
        .eq("id", conversationId)
        .maybeSingle();
      dealId = (reread?.deal_id as string | null) ?? null;
      if (!dealId) throw new Error("conversation has no linked deal after the double-yes race");
    }
  } else {
    await db.from("conversations").update({ consent: "yes" }).eq("id", conversationId);
  }

  const history = await opts.loadHistory().catch(async (e) => {
    // a failed Yes (ILMU down, provider error) must not leave her with an
    // empty deal and no card: back to pending, keep the deal link so a
    // second Yes reuses this deal, and surface the error
    await db.from("conversations").update({ consent: "pending" }).eq("id", conversationId);
    throw e;
  });
  const names = [conversation.peer_name, conversation.peer_handle].filter(
    (n): n is string => typeof n === "string" && n.length > 0
  );
  try {
    await appendToDeal(db, {
      dealId: dealId as string,
      ownerId: userId,
      messages: history,
      names,
      source: { kind: "chat", ref: conversationId },
    });
  } catch (e) {
    await db.from("conversations").update({ consent: "pending" }).eq("id", conversationId);
    throw e;
  }
  return { dealId, added: 0 };
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class AlreadyDecidedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlreadyDecidedError";
  }
}
