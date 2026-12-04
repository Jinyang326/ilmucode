import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { mockCalls, signIn } from "./helpers";

/**
 * The Instagram inbox journey on the throwaway account, with the Graph API
 * faked by the mock server: a seeded connection syncs, a consent card
 * appears on /inbox (with no message text ever requested), Yes opens a deal built from
 * the mock's messages, No makes the second card disappear untouched.
 * Teardown removes nothing extra — the user's rows go by cascade.
 */

const CONNECTION_SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const CONV_YES = "t-17900000000000001";
const CONV_NO = "t-17900000000000002";

test.describe.configure({ mode: "serial" });

/** Seal a fake token with the same AES-256-GCM box the app uses. */
async function seal(text: string): Promise<string> {
  const { createCipheriv, randomBytes } = await import("node:crypto");
  const key = Buffer.from(CONNECTION_SECRET, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
}

test.beforeAll(async () => {
  // fail fast when the 0003 tables are missing (migration not run yet)
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { error } = await admin.from("connections").select("id").limit(1);
  if (error && (error.code === "PGRST205" || error.code === "42P01")) {
    throw new Error("run supabase/migrations/0003_channels.sql in the Supabase SQL editor first");
  }
});

test("a. seeded connection syncs and the consent cards appear without message text", async ({ page }) => {
  const userId = process.env.E2E_USER_ID;
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { error } = await admin
    .from("connections")
    .insert({
      user_id: userId,
      provider: "instagram",
      external_account_id: "17800000000000009",
      display_name: "e2e_her_account",
      token_encrypted: await seal("e2e-fake-graph-token"),
      status: "active",
    })
    .select("id");
  expect(error).toBeFalsy();

  await signIn(page);
  await page.goto("/inbox");
  // the inbox syncs once on load; both cards appear
  await expect(page.getByText("Yes Brand messaged you")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No Brand messaged you")).toBeVisible();
  await expect(page.getByText(/You don't follow each other/).first()).toBeVisible();
  await expect(page.getByText("We have not read this conversation. Say no and we never will.")).toHaveCount(2);

  // no request asked for the text field itself ("message" as an exact field
  // token, so "messages.limit(1)..." does not count)
  const TEXT_FIELD = /(^|[{,])message([,}]|$)/;
  const { graphRequests } = await mockCalls();
  expect(graphRequests.length).toBeGreaterThan(0);
  for (const r of graphRequests) {
    expect(TEXT_FIELD.test(r.fields)).toBe(false);
  }
});

test("b. Yes asks for the campaign, then records it with the mock's terms", async ({ page }) => {
  await signIn(page);
  await page.goto("/inbox");

  // yes asks which campaign first; a new one named after the person is preselected
  await page.getByRole("button", { name: "Yes, start recording" }).first().click();
  await expect(page.getByLabel("New campaign name")).toHaveValue("Yes Brand");
  await page.getByRole("button", { name: "Start recording", exact: true }).click();
  // the inbox stays open and offers the campaign instead of jumping to it
  await expect(page.getByText("Recording into Yes Brand.")).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/inbox/);
  await page.getByRole("link", { name: "Open campaign" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.getByText("Yes Brand").first()).toBeVisible();

  // the mock's messages carried a fee and a Douyin ask; the mock ILMU
  // extracted them (the same rules as the import journey)
  await expect(page.getByText("RM500 fee").first()).toBeVisible();
  await expect(page.getByText("1 Douyin video").first()).toBeVisible();

  // the history was read: the conversation node was asked for the text field
  const TEXT_FIELD = /(^|[{,])message([,}]|$)/;
  const { graphRequests } = await mockCalls();
  expect(graphRequests.some((r) => r.path === `/${CONV_YES}` && TEXT_FIELD.test(r.fields))).toBe(true);
  // the No conversation was never asked for it
  expect(graphRequests.some((r) => r.path === `/${CONV_NO}` && TEXT_FIELD.test(r.fields))).toBe(false);
});

test("c. No makes the second card disappear, its chat never read", async ({ page }) => {
  await signIn(page);
  await page.goto("/inbox");

  await expect(page.getByText("No Brand messaged you")).toBeVisible();
  await page.getByRole("button", { name: "No", exact: true }).click();
  await expect(page.getByText("No Brand messaged you")).toHaveCount(0, { timeout: 10_000 });

  // still no text field was requested for the No conversation
  const TEXT_FIELD = /(^|[{,])message([,}]|$)/;
  const { graphRequests } = await mockCalls();
  expect(graphRequests.some((r) => r.path === `/${CONV_NO}` && TEXT_FIELD.test(r.fields))).toBe(false);
  // and nothing was ever stored for it: no messages row references its messages
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { data: stored } = await admin.from("messages").select("external_id").eq("external_id", "ig-mid-9");
  expect(stored ?? []).toHaveLength(0);
});
