import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * One social account (one provider + external id) belongs to one BriefCheck
 * user, whatever the row's status — active, error or revoked. A revoked row
 * still names its old owner: re-owning it would let the new owner's sync
 * write into the old owner's chats. This check guards every connect path
 * before any upsert.
 */
export async function ownedByAnotherUser(
  db: SupabaseClient,
  provider: string,
  externalAccountId: string,
  userId: string
): Promise<boolean> {
  const { data, error } = await db
    .from("connections")
    .select("user_id")
    .eq("provider", provider)
    .eq("external_account_id", externalAccountId)
    .maybeSingle();
  // fail closed: a DB error must never read as "hers" (the caller would
  // then take over a row that may belong to someone else)
  if (error) throw new Error(error.message);
  return data != null && data.user_id !== userId;
}
