/**
 * Global setup: create ONE throwaway e2e user in the team's real Supabase
 * project with the service-role key, and pass its email/password/id to the
 * specs through process.env only (never printed, logged or written to disk).
 *
 * Safety rules:
 * - Refuses to run when NEXT_PUBLIC_SUPABASE_URL is not localhost unless
 *   E2E_ALLOW_REMOTE=1 is set (the "e2e" npm script sets it).
 * - First deletes LEFTOVER users from a crashed previous run: users whose
 *   email ends with exactly "@briefcheck.test". Nothing else is touched —
 *   deals, messages, terms, rate cards and outcomes go with them through
 *   the schema's on delete cascade.
 */
import { createClient } from "@supabase/supabase-js";

const EMAIL_SUFFIX = "@briefcheck.test";

async function getAdmin() {
  const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (from .env.local).");
  }
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(SUPABASE_URL);
  if (!isLocalhost && process.env.E2E_ALLOW_REMOTE !== "1") {
    throw new Error(
      "Refusing to run e2e against the remote Supabase project. " +
        "Set E2E_ALLOW_REMOTE=1 to allow it (npm run e2e sets it)."
    );
  }
  return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
}

async function deleteLeftoverUsers(admin) {
  // listUsers returns one page; walk every page so a crashed run's user is
  // always found, no matter how many users the project has
  let page = 1;
  for (;;) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`could not list users: ${error.message}`);
    for (const user of data.users) {
      if (user.email && user.email.endsWith(EMAIL_SUFFIX)) {
        const { error: delErr } = await admin.auth.admin.deleteUser(user.id);
        if (delErr) throw new Error(`could not delete leftover user: ${delErr.message}`);
      }
    }
    if (data.users.length < 1000) return;
    page += 1;
  }
}

export default async function globalSetup() {
  const admin = await getAdmin();
  await deleteLeftoverUsers(admin);

  const email = `e2e-${Date.now()}${EMAIL_SUFFIX}`;
  const password = crypto.randomUUID() + "Aa1!";
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw new Error(`could not create the e2e user: ${error.message}`);

  process.env.E2E_USER_EMAIL = email;
  process.env.E2E_USER_PASSWORD = password;
  process.env.E2E_USER_ID = data.user.id;
  console.log(`e2e: created throwaway user ${email} (id ${data.user.id})`);
}
