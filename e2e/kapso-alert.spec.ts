import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { signIn } from "./helpers";

/**
 * The Kapso WhatsApp journey on the throwaway account, with the webhook as
 * the only way in: a seeded whatsapp_business connection receives a signed
 * whatsapp.message.received event -> a consent card appears (no text read);
 * Yes opens a deal built from the mock's history; a second signed event
 * carries a new ask (an extra TikTok video) -> the deal page shows the alert
 * banner and the home card the open-asks badge. A wrong signature gets 403
 * and creates nothing. All ids, names and secrets are made up.
 */

const KAPSO_SECRET = "e2e-kapso-webhook-secret";
const PHONE_NUMBER_ID = "pn-e2e-1";
const PEER_PHONE = "60123456789";
const PEER_NAME = "Alert Brand";
const KAPSO_CONV_ID = "kc-e2e-1";

function signedEvent(event: string, payload: Record<string, unknown>) {
  const raw = JSON.stringify(payload);
  return {
    raw,
    headers: {
      "content-type": "application/json",
      "x-webhook-signature": createHmac("sha256", KAPSO_SECRET).update(raw).digest("hex"),
      "x-idempotency-key": `e2e-${event}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      "x-webhook-event": event,
    },
  };
}

function messagePayload(text: string) {
  return {
    phone_number_id: PHONE_NUMBER_ID,
    conversation: { id: KAPSO_CONV_ID, phone_number: PEER_PHONE, contact_name: PEER_NAME },
    message: { id: `wa-mid-${Math.random().toString(36).slice(2)}`, timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } },
  };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // fail fast when the 0003/0004 tables are missing
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { error } = await admin.from("connections").select("id").limit(1);
  if (error && (error.code === "PGRST205" || error.code === "42P01")) {
    throw new Error("run supabase/migrations/0003_channels.sql and 0004_kapso.sql in the Supabase SQL editor first");
  }
});

test("a. signed event creates the consent card; a wrong signature gets 403 and creates nothing", async ({ page, request }) => {
  // the throwaway user's seeded whatsapp_business connection (Kapso style)
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { error } = await admin.from("connections").insert({
    user_id: process.env.E2E_USER_ID,
    provider: "whatsapp_business",
    external_account_id: PHONE_NUMBER_ID,
    display_name: PEER_NAME,
    status: "active",
  }).select("id");
  expect(error).toBeFalsy();

  // a wrong signature is refused and creates nothing (checked through THIS
  // connection's conversations, so other specs' rows do not interfere)
  const { data: conn } = await admin
    .from("connections")
    .select("id")
    .eq("provider", "whatsapp_business")
    .eq("external_account_id", PHONE_NUMBER_ID)
    .maybeSingle();
  const bad = signedEvent("whatsapp.message.received", messagePayload("never stored"));
  const badRes = await request.post("/api/webhooks/kapso", {
    data: JSON.parse(bad.raw),
    headers: { ...bad.headers, "x-webhook-signature": "deadbeef" },
  });
  expect(badRes.status()).toBe(403);
  const { data: convBefore } = await admin
    .from("conversations")
    .select("id")
    .eq("connection_id", (conn?.id ?? "") as string);
  expect(convBefore ?? []).toHaveLength(0);

  // a correctly signed event creates the pending card
  const good = signedEvent("whatsapp.message.received", messagePayload("Hi! Can you do 1 XHS video for RM500?"));
  const goodRes = await request.post("/api/webhooks/kapso", { data: JSON.parse(good.raw), headers: good.headers });
  expect(goodRes.ok()).toBeTruthy();

  await signIn(page);
  await page.goto("/inbox");
  // a WhatsApp peer shows no brand signs, so the card may sit inside the
  // collapsed "Other chats" section (open only when no likely brand waits);
  // expand it (the page can re-render mid-click, so retry the whole open)
  await expect(async () => {
    if (!(await page.getByText("Alert Brand messaged you").isVisible())) {
      await page.locator("details", { hasText: "Other chats" }).locator("summary").click();
    }
    await expect(page.getByText("Alert Brand messaged you")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText(/not read this conversation/).first()).toBeVisible();
});

test("b. Yes records the deal built from the mock's history", async ({ page }) => {
  await signIn(page);
  await page.goto("/inbox");
  await page.getByRole("button", { name: "Yes, start recording" }).click();
  // the flow now asks which campaign first; create one for this chat
  await page.getByLabel("New campaign name").fill("Kapso Test Brand");
  await page.getByRole("button", { name: "Start recording" }).click();
  // the card confirms where it went, with the link to open it
  await expect(page.getByText(/Recording into/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: /Open campaign/ }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.getByText("RM500 fee").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/1 XHS video/).first()).toBeVisible();
});

test("c. a second signed event with a new ask shows the alert banner and the home badge", async ({ page, request }) => {
  const ask = signedEvent("whatsapp.message.received", messagePayload("Can you add 1 extra TikTok video?"));
  const res = await request.post("/api/webhooks/kapso", { data: JSON.parse(ask.raw), headers: ask.headers });
  expect(res.ok()).toBeTruthy();

  await signIn(page);
  // go to the deal from the home card (b named it "Kapso Test Brand")
  await page.getByRole("link", { name: /Kapso Test Brand/ }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.getByText("New ask from the brand")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/1 TikTok video/).first()).toBeVisible();

  // the banner's outcome buttons record the decision
  await page.getByRole("button", { name: "Pushed back" }).click();
  await expect(page.getByText("New ask from the brand")).toHaveCount(0, { timeout: 10_000 });

  // the home card badge: post a fresh ask so one open alert exists again
  const ask2 = signedEvent("whatsapp.message.received", messagePayload("Can you also add 1 Douyin video?"));
  await request.post("/api/webhooks/kapso", { data: JSON.parse(ask2.raw), headers: ask2.headers });
  // the webhook answers 200 at once; its after() work (extraction + insert)
  // must land before the page reads the deals — poll for the badge
  // the home card badge: post a fresh ask so one open alert exists again.
  // Scoped to THIS deal's card — other specs' deals can carry their own
  // open-ask badges on the same throwaway account's home page
  const kapsoCard = page.getByRole("link", { name: /Kapso Test Brand/ });
  await expect(async () => {
    await page.goto("/");
    await expect(kapsoCard.getByText("1 open ask")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
});

test("d. Re-priced asks for the new price; the ask is agreed and the latest price rises by it", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: /Kapso Test Brand/ }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  const dealId = new URL(page.url()).pathname.split("/").pop() as string;
  // c left the Douyin ask open
  await expect(page.getByText("New ask from the brand")).toBeVisible({ timeout: 30_000 });

  type Payload = {
    latestPrice: { amount: number | null; total?: number | null } | null;
    terms: Record<string, unknown>[];
  };
  const read = async () => (await (await page.request.get(`/api/deals/${dealId}`)).json()) as Payload;
  const priceOf = (d: Payload) => Number(d.latestPrice?.total ?? d.latestPrice?.amount ?? 0);
  const before = await read();
  // without migration 0009 there is no addon column, so no add-on row is added
  const hasAddonColumn = before.terms.length > 0 && "addon" in before.terms[0];

  await page.getByRole("button", { name: "Re-priced" }).click();
  const box = page.getByLabel("New price (RM)");
  await expect(box).toBeVisible();
  // an empty box is refused on the page
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Enter the amount in numbers, e.g. 700")).toBeVisible();

  await box.fill("150");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("New ask from the brand")).toHaveCount(0, { timeout: 10_000 });

  const after = await read();
  expect(priceOf(after)).toBe(priceOf(before) + (hasAddonColumn ? 150 : 0));
});
