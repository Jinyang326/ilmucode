/**
 * Global teardown: delete the throwaway e2e user created in global setup,
 * with the service-role key. The user's deals, messages, terms, rate cards
 * and outcomes go with it through the schema's on delete cascade. Only this
 * run's user id (E2E_USER_ID) is deleted; nothing else is touched.
 */
import { createClient } from "@supabase/supabase-js";

export default async function globalTeardown() {
  const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const userId = process.env.E2E_USER_ID;
  const email = process.env.E2E_USER_EMAIL;

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (from .env.local).");
  }
  if (!userId) {
    console.log("e2e: no E2E_USER_ID — setup did not create a user, nothing to delete.");
    return;
  }
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) throw new Error(`could not delete the e2e user: ${error.message}`);
  console.log(`e2e: deleted throwaway user ${email} (id ${userId})`);
}
