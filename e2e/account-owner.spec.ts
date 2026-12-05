import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { signIn } from "./helpers";

/**
 * One user, several Instagram accounts on one Apps card: both handles on
 * the identity line, and Disconnect still disconnects ALL of that app's
 * rows. The rows are seeded through the admin client for the throwaway
 * @briefcheck.test user (made-up ids and handles); Instagram is never
 * actually synced here (its token is a made-up seal).
 */

const CONNECTION_SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

/** The throwaway user's admin client (service role, session never kept). */
function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

/** Seal a fake token with the same AES-256-GCM box the app uses. */
async function seal(text: string): Promise<string> {
  const { createCipheriv, randomBytes } = await import("node:crypto");
  const key = Buffer.from(CONNECTION_SECRET, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
}

test("several Instagram accounts: both handles on the card; Disconnect revokes both", async ({ page }) => {
  const userId = process.env.E2E_USER_ID!;
  const run = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const token = await seal(`made-up-${run}`);

  const { data: rows, error } = await admin()
    .from("connections")
    .insert([
      {
        user_id: userId,
        provider: "instagram",
        external_account_id: `ig-owner-a-${run}`,
        display_name: "@brand_a",
        token_encrypted: token,
        status: "active",
      },
      {
        user_id: userId,
        provider: "instagram",
        external_account_id: `ig-owner-b-${run}`,
        display_name: "@brand_b",
        token_encrypted: token,
        status: "active",
      },
    ])
    .select("id");
  expect(error).toBeFalsy();
  const ids = (rows ?? []).map((r) => r.id as string);

  await signIn(page);
  await page.goto("/#apps");
  await page.reload();

  // the card lists BOTH handles on its identity line
  const card = page.locator("li").filter({ hasText: "Instagram" }).first();
  await expect(card.getByText(/DMs from your professional account/)).toHaveCount(0);
  await expect(card.getByText(/@brand_a · @brand_b/)).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();

  // Disconnect (inline confirm) revokes both rows of the app
  await card.getByRole("button", { name: "Disconnect", exact: true }).first().click();
  await card.getByRole("button", { name: "Disconnect", exact: true }).last().click();
  // instagram's Connect is a link, not a button
  await expect(card.getByRole("link", { name: "Connect", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/DMs from your professional account/)).toBeVisible({ timeout: 30_000 });

  const { data: after } = await admin().from("connections").select("status").in("id", ids);
  expect(after).toHaveLength(2);
  for (const row of after ?? []) expect(row.status).toBe("revoked");

  await admin().from("connections").delete().in("id", ids);
});
