/**
 * The optional first-message check, shared by Instagram and WhatsApp. Off
 * unless she turned it on (user_settings.prescreen). The text is masked, sent
 * to ILMU once, and dropped; only { work, why } is stored on the card.
 * Never throws: a failed check just leaves the card without it.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { getIlmuConfig, prescreenFirstMessage, type Prescreen } from "../ilmu";
import { redact, redactNames } from "../redact";

export async function prescreenEnabled(db: SupabaseClient, userId: string): Promise<boolean> {
  try {
    const { data } = await db.from("user_settings").select("prescreen").eq("user_id", userId).maybeSingle();
    return data?.prescreen === true;
  } catch {
    return false;
  }
}

export async function checkFirstMessage(text: string, names: string[]): Promise<Prescreen | null> {
  const clean = text.trim();
  if (!clean) return null;
  try {
    const masked = redactNames(redact(clean).text, names).text;
    return await prescreenFirstMessage(getIlmuConfig(), masked);
  } catch (e) {
    console.error(`first-message check failed: ${(e as Error).message}`);
    return null;
  }
}
