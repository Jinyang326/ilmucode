/**
 * Admin password reset — run locally with the service-role key:
 *   node scripts/reset-password.mjs <email> <newPassword>
 * The API route stays out of the app on purpose: a public reset endpoint with
 * a team check is one leak away from account takeover, and pilot users are
 * recruited in person, so a team member running a local script is the reset
 * path the proposal can defend.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const [email, newPassword] = process.argv.slice(2);
if (!email || !newPassword) {
  console.log("usage: node scripts/reset-password.mjs <email> <newPassword>");
  process.exit(1);
}
if (newPassword.length < 8) {
  console.log("the new password must meet the sign-up rules (8+ chars)");
  process.exit(1);
}

const env = {};
for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) env[m[1]] = m[2].trim();
}

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
const { data: users } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
const user = (users?.users ?? []).find((u) => u.email === email);
if (!user) {
  console.log(`no account with email ${email}`);
  process.exit(1);
}
const { error } = await admin.auth.admin.updateUserById(user.id, { password: newPassword });
if (error) {
  console.log("reset failed:", error.message);
  process.exit(1);
}
console.log(`password reset for ${email} — tell them to sign in and change it to their own.`);
