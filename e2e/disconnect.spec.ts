import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { signIn } from "./helpers";

/**
 * The Disconnect option on the Apps tab, against the real routes and the
 * real Supabase rows of the throwaway @briefcheck.test user (seeded with
 * the admin client, cleaned by global teardown). The mock's default
 * scenario stays untouched: WeChat is never synced here (no getupdates
 * call), only the connection rows and the disconnect route are exercised.
 * All ids and tokens are made up.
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

test.describe.configure({ mode: "serial" });

test("a. disconnect: the card goes back to Connect, both rows revoked, notes stay", async ({ page }) => {
  const userId = process.env.E2E_USER_ID!;
  const run = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const token = await seal(JSON.stringify({ token: `made-up-${run}`, baseurl: "https://ilinkai.example.test" }));

  // one active WeChat connection plus one stale error row of the same provider
  const { data: rows, error } = await admin()
    .from("connections")
    .insert([
      {
        user_id: userId,
        provider: "wechat",
        external_account_id: `wx-disc-active-${run}`,
        display_name: "WeChat ClawBot",
        token_encrypted: token,
        status: "active",
      },
      {
        user_id: userId,
        provider: "wechat",
        external_account_id: `wx-disc-error-${run}`,
        display_name: "WeChat ClawBot",
        token_encrypted: token,
        status: "error",
      },
    ])
    .select("id");
  expect(error).toBeFalsy();
  const ids = (rows ?? []).map((r) => r.id as string);

  // one note of the (to-be-revoked) connection, to prove notes survive
  const { error: itemErr } = await admin().from("inbox_items").insert({
    user_id: userId,
    connection_id: ids[0],
    kind: "text",
    masked_text: "made-up note kept after disconnect",
  });
  expect(itemErr).toBeFalsy();

  await signIn(page);
  await page.goto("/#apps");
  await page.reload();

  // the active row shows as connected; the stale error row must NOT raise
  // the "access expired" banner (an active connection exists)
  const card = page.locator("li").filter({ hasText: "WeChat" }).first();
  await expect(card.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/access expired/i)).toHaveCount(0);
  // something is connected, so the Sync now button shows
  await expect(page.getByRole("button", { name: "Sync now" })).toBeVisible();

  // the small text button, then the inline confirm (no window.confirm)
  await card.getByRole("button", { name: "Disconnect", exact: true }).first().click();
  await expect(card.getByText(/BriefCheck stops reading it/i)).toBeVisible();
  await card.getByRole("button", { name: "Disconnect", exact: true }).last().click();

  // back to the plain Connect state, the note says so, the banner is gone
  await expect(card.getByRole("button", { name: "Connect", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("WeChat disconnected.")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/Notes you forward to your ClawBot/i)).toBeVisible();
  // WeChat was the throwaway user's only app: with every row revoked nothing
  // counts as connected, so Sync now is gone
  await expect(page.getByRole("button", { name: "Sync now" })).toHaveCount(0);
  // and the home page's connect hint is back (the count hit 0)
  await page.goto("/");
  await page.reload();
  await expect(page.getByText("Connect Instagram, WhatsApp or WeChat to start.")).toBeVisible({ timeout: 30_000 });

  // in the database: both rows revoked, tokens cleared, the note still there
  const { data: after } = await admin()
    .from("connections")
    .select("status, token_encrypted")
    .in("id", ids);
  expect(after).toHaveLength(2);
  for (const row of after ?? []) {
    expect(row.status).toBe("revoked");
    expect(row.token_encrypted).toBeNull();
  }
  const { data: items } = await admin()
    .from("inbox_items")
    .select("id")
    .eq("user_id", userId)
    .eq("connection_id", ids[0]);
  expect(items).toHaveLength(1);

  // clean up this run's rows the way the UI cannot (the note too: teardown
  // deletes the user, but the item would keep its connection row)
  await admin().from("inbox_items").delete().eq("connection_id", ids[0]);
  await admin().from("connections").delete().in("id", ids);
});

test("b. cancel leaves the app connected", async ({ page }) => {
  const userId = process.env.E2E_USER_ID!;
  const run = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const token = await seal(JSON.stringify({ token: `made-up-${run}`, baseurl: "https://ilinkai.example.test" }));

  const { data: rows, error } = await admin()
    .from("connections")
    .insert({
      user_id: userId,
      provider: "wechat",
      external_account_id: `wx-disc-cancel-${run}`,
      display_name: "WeChat ClawBot",
      token_encrypted: token,
      status: "active",
    })
    .select("id");
  expect(error).toBeFalsy();
  const id = (rows ?? [])[0].id as string;

  await signIn(page);
  await page.goto("/#apps");
  await page.reload();

  const card = page.locator("li").filter({ hasText: "WeChat" }).first();
  await expect(card.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  await card.getByRole("button", { name: "Disconnect", exact: true }).first().click();
  await card.getByRole("button", { name: "Cancel", exact: true }).click();

  // still connected, no confirm on screen
  await expect(card.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/BriefCheck stops reading it/i)).toHaveCount(0);

  const { data: after } = await admin().from("connections").select("status").eq("id", id).single();
  expect(after?.status).toBe("active");

  await admin().from("connections").delete().eq("id", id);
});
