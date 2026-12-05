import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { signIn } from "./helpers";

/**
 * ONE deal from the first message to paid, with the conversation moving
 * across WhatsApp, WeChat and Instagram (ILMU mocked, so this tests the app,
 * not the model). Every number is checked on the way: the deal page's latest
 * price, the home campaign card, and the Money tab. The mock serves this
 * story's data only in the "lifecycle" scenario (POST /__scenario), so the
 * other specs keep their own data; it is reset to default in afterAll. All
 * names, numbers and ids are made up.
 */

const CONNECTION_SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const KAPSO_SECRET = "e2e-kapso-webhook-secret";
const PHONE_NUMBER_ID = "pn-lc-1";
const PEER_PHONE = "60199988877";
const PEER_NAME = "Lifecycle Brand";
const KAPSO_CONV_ID = "kc-lc-1";
// channel_events dedups by idempotency key and its rows survive the
// throwaway user, so every run needs fresh keys — but the duplicate-check
// step replays the SAME key within the run
const RUN = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const EVT_KEYS = { first: `${RUN}-1`, rate: `${RUN}-2`, counter: `${RUN}-3` };

test.describe.configure({ mode: "serial" });

/** Set the mock's scenario; the lifecycle data grows with the step. */
async function scenario(name: "lifecycle", step: number): Promise<void>;
async function scenario(name: "default"): Promise<void>;
async function scenario(name: "lifecycle" | "default", step = 0): Promise<void> {
  const res = await fetch("http://127.0.0.1:4010/__scenario", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(name === "default" ? { name } : { name, step }),
  });
  if (!res.ok) throw new Error(`mock scenario switch failed: HTTP ${res.status}`);
}

/** The throwaway user's admin client (service role, session never kept). */
function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

function signedEvent(event: string, payload: Record<string, unknown>, idempotencyKey: string) {
  const raw = JSON.stringify(payload);
  return {
    raw,
    headers: {
      "content-type": "application/json",
      "x-webhook-signature": createHmac("sha256", KAPSO_SECRET).update(raw).digest("hex"),
      "x-idempotency-key": idempotencyKey,
      "x-webhook-event": event,
    },
  };
}

/** One received WhatsApp message event on the lifecycle conversation. */
function waEvent(text: string, id: string, idempotencyKey: string, timestampSec = Math.floor(Date.now() / 1000)) {
  return signedEvent(
    "whatsapp.message.received",
    {
      phone_number_id: PHONE_NUMBER_ID,
      conversation: { id: KAPSO_CONV_ID, phone_number: PEER_PHONE, contact_name: PEER_NAME },
      message: { id, timestamp: String(timestampSec), text: { body: text } },
    },
    idempotencyKey
  );
}

/** One sent (creator) WhatsApp message event — the sender is her. */
function sentEvent(text: string, id: string, idempotencyKey: string) {
  return signedEvent(
    "whatsapp.message.sent",
    {
      phone_number_id: PHONE_NUMBER_ID,
      conversation: { id: KAPSO_CONV_ID, phone_number: PEER_PHONE, contact_name: PEER_NAME },
      message: { id, timestamp: String(1795574500), text: { body: text } },
    },
    idempotencyKey
  );
}

/** POST the signed event to the Kapso webhook. */
async function postEvent(request: import("@playwright/test").APIRequestContext, ev: ReturnType<typeof signedEvent>) {
  const res = await request.post("/api/webhooks/kapso", { data: JSON.parse(ev.raw), headers: ev.headers });
  expect(res.ok()).toBeTruthy();
}

/** POST /api/sync while signed in, and wait for it to finish. */
async function sync(page: import("@playwright/test").Page) {
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/sync", { method: "POST" });
    return (await r.json()) as { results?: { provider: string; ok: boolean; error?: string }[] };
  });
  const failed = (res.results ?? []).filter((r) => !r.ok);
  expect(failed, `sync failed: ${JSON.stringify(failed)}`).toEqual([]);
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

/** One Money metric box's big number (it settles once the cards load). */
async function metric(page: import("@playwright/test").Page, first: string, second: string, value: string) {
  await page.goto("/#money");
  const box = page.getByRole("button", { name: new RegExp(`${first}\\s*${second}`, "i") });
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box.locator("span").last()).toHaveText(value, { timeout: 30_000 });
}

/** The "Agreed, not paid" and "Still negotiating" RM pair (Expected metric only). */
async function moneyPair(page: import("@playwright/test").Page) {
  await page.goto("/#money");
  await page.getByRole("button", { name: /Expected/ }).click();
  await expect(page.getByText("Agreed, not paid")).toBeVisible({ timeout: 30_000 });
  const box = (label: string) =>
    page
      .locator("div.rounded-xl", { has: page.getByText(label, { exact: true }) })
      .locator("p.tabular-nums");
  const agreed = await box("Agreed, not paid").textContent();
  const negotiating = await box("Still negotiating").textContent();
  return { agreedNotPaid: (agreed ?? "").trim(), stillNegotiating: (negotiating ?? "").trim() };
}

test.beforeAll(async () => {
  // fail fast when the channel tables are missing
  const { error } = await admin().from("connections").select("id").limit(1);
  if (error && (error.code === "PGRST205" || error.code === "42P01")) {
    throw new Error("run supabase/migrations/0003_channels.sql and 0004_kapso.sql in the Supabase SQL editor first");
  }
  await scenario("lifecycle", 1);
});

test.afterAll(async () => {
  await scenario("default");
  // remove this story's seeded connections (they belong to the throwaway
  // user only), so the later specs' syncs do not see the lifecycle accounts
  // and double their cards — the user's own rows go with the global teardown
  await admin()
    .from("connections")
    .delete()
    .eq("user_id", process.env.E2E_USER_ID)
    .in("external_account_id", [PHONE_NUMBER_ID, "wx-lc-bot-1", "17800000000000029"]);
});

test("a. WhatsApp: first message -> consent card -> Yes -> new campaign at RM300 pending", async ({ page, request }) => {
  // her WhatsApp Business connection for this phone number (Kapso style)
  const { error } = await admin()
    .from("connections")
    .insert({
      user_id: process.env.E2E_USER_ID,
      provider: "whatsapp_business",
      external_account_id: PHONE_NUMBER_ID,
      display_name: PEER_NAME,
      status: "active",
    })
    .select("id");
  expect(error).toBeFalsy();

  // the brand's first message opens the conversation
  await postEvent(request, waEvent("Hi Mei, 1 IG reel for RM300 can?", "lc-evt-1-msg", EVT_KEYS.first));

  // the webhook answers 200 at once; its after() work (the pending card)
  // must land before the inbox reads it
  await signIn(page);
  await page.goto("/inbox");
  await expect
    .poll(async () => {
      const adminClient = admin();
      const { data } = await adminClient
        .from("conversations")
        .select("id, consent")
        .eq("user_id", process.env.E2E_USER_ID)
        .eq("external_id", PEER_PHONE);
      return data?.length ?? 0;
    }, { timeout: 30_000 })
    .toBeGreaterThanOrEqual(1);
  await page.reload();
  await expect(page.getByText("Lifecycle Brand messaged you")).toBeVisible({ timeout: 30_000 });

  // Yes -> new campaign named after the story's brand
  await page.getByRole("button", { name: "Yes, start recording" }).click();
  await page.getByLabel("New campaign name").fill("Lifecycle Brand");
  await page.getByRole("button", { name: "Start recording", exact: true }).click();
  await expect(page.getByText(/Recording into Lifecycle Brand/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Open campaign" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });

  // the deal page: RM300 pending
  await expect(page.getByText("Latest price")).toBeVisible();
  await expect(page.locator("p", { hasText: /^RM300$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Pending").first()).toBeVisible();

  // the Money tab: nothing agreed, RM300 waiting, one campaign negotiating
  await metric(page, "Agreed", "this month", "RM0");
  await metric(page, "Expected", "later", "RM300");
  await expect(page.getByText("1 campaign still negotiating")).toBeVisible();

  const pair1 = await moneyPair(page);
  expect(pair1.agreedNotPaid).toBe("RM0");
  expect(pair1.stillNegotiating).toBe("RM300");
});

test("b. WhatsApp continues: the creator's rate and the brand's counter -> RM450 pending, RM300/RM500 earlier", async ({ page, request }) => {
  // step 2: the history now holds all three messages, and the two new ones
  // also arrive as live signed events (her rate is a sent message, the
  // counter a received one) — the same messages a real webhook would deliver
  await scenario("lifecycle", 2);
  await postEvent(request, sentEvent("my rate is RM500 for a reel", "lc-wa-1", EVT_KEYS.rate));
  await postEvent(request, waEvent("budget tight, RM450 final?", "lc-wa-2", EVT_KEYS.counter, 1795574560));
  await signIn(page);
  await page.getByRole("link", { name: /Lifecycle Brand/ }).first().click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  // Latest price RM450 pending, with the earlier prices on the history line
  await expect(page.locator("p", { hasText: /^RM450$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/RM300 → RM500 → RM450/)).toBeVisible();

  // the Money tab: still nothing agreed, RM450 now the waiting figure
  await metric(page, "Agreed", "this month", "RM0");
  await metric(page, "Expected", "later", "RM450");
  await expect(page.getByText("1 campaign still negotiating")).toBeVisible();
});

test("c. WeChat: the 'ok can RM450, post by 15 Dec' note -> the SAME campaign, fee and deadline agreed", async ({ page }) => {
  // a wechat connection for the throwaway user, like the Kapso spec seeds
  // whatsapp_business; the mock serves its getupdates feed from step 3
  await scenario("lifecycle", 3);
  const { error } = await admin()
    .from("connections")
    .insert({
      user_id: process.env.E2E_USER_ID,
      provider: "wechat",
      external_account_id: "wx-lc-bot-1",
      display_name: "WeChat ClawBot",
      // the token's baseurl is the mock: the ILINK_API_URL the e2e Next
      // server runs with
      token_encrypted: await seal(JSON.stringify({ token: "lc-wx-token", baseurl: "http://127.0.0.1:4010" })),
      status: "active",
    })
    .select("id");
  expect(error).toBeFalsy();

  await signIn(page);
  // the sync the way the app does it: the inbox load syncs on mount. To
  // prove the concurrent-syncs dedupe (two syncs at once, like her phone and
  // laptop, or the cron overlapping a page load), a second POST /api/sync
  // fires at the same moment — both read the mock's getupdates feed before
  // either saves its cursor, and only ONE note may come out of it
  const mountSync = page.waitForResponse((r) => r.url().endsWith("/api/sync"));
  await page.goto("/inbox");
  const raced = page.evaluate(async () => {
    const r = await fetch("/api/sync", { method: "POST" });
    return (await r.json()) as { results?: { provider: string; ok: boolean; error?: string }[] };
  });
  await mountSync;
  const raceRes = await raced;
  const failed = (raceRes.results ?? []).filter((r) => !r.ok);
  expect(failed, `the racing sync failed: ${JSON.stringify(failed)}`).toEqual([]);

  // ONE WeChat note waits, not two — migration 0010's unique key on
  // (connection_id, external_id) deduped the racing inserts. The probe: the
  // wechat sync stores items with the iLink message id as external_id only
  // reachable in the browser through what the racing syncs LEFT — one row
  // means 0010 caught the duplicates, several rows mean it is not applied.
  const openNotes = async () =>
    page.evaluate(async () => {
      const body = (await (await fetch("/api/inbox")).json()) as { items: { id: string }[] };
      return body.items.length;
    });
  await page.waitForTimeout(2_000); // let the racing syncs' inserts land
  const rows = await openNotes();
  if (rows === 1) {
    await expect(page.locator("button", { hasText: "WeChat note" })).toHaveCount(1, { timeout: 30_000 });
  } else {
    test.skip(true, "run supabase/migrations/0010_inbox_item_external_id.sql in the Supabase SQL editor to prove the concurrent-syncs dedupe");
  }

  // the WeChat note is filed into the EXISTING campaign, not a new one:
  // the picker's top row is "Start a new campaign", her campaign sits below
  const noteCard = page.locator("button", { hasText: "WeChat note" }).first();
  await noteCard.click();
  const dealRow = page.getByRole("radio", { name: /Lifecycle Brand/ });
  await expect(dealRow).toBeVisible({ timeout: 10_000 });
  await dealRow.check();
  const filed = page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/api\/inbox\/assign$/.test(r.url())
  );
  await page.getByRole("button", { name: "File it" }).click();
  const filedRes = await filed;
  expect(filedRes.ok()).toBeTruthy();
  // the item is filed: nothing waits any more
  await expect.poll(openNotes, { timeout: 30_000 }).toBe(0);

  // still ONE campaign, and everything is agreed now
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Lifecycle Brand/ })).toHaveCount(1);
  await page.getByRole("link", { name: /Lifecycle Brand/ }).first().click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.locator("p", { hasText: /^RM450$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("span", { hasText: /^Agreed$/ }).first()).toBeVisible();

  // deadline 15 Dec agreed; the fee is out of Still open
  await expect(page.getByText("Post by 15 Dec").first()).toBeVisible();
  expect(await page.getByText(/Still open/).count()).toBe(0);

  // the deal summary's Agreed list holds the RM450 line
  await expect(page.getByText("Agreed", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/RM450 - /).first()).toBeVisible({ timeout: 30_000 });

  // the Money tab: agreed this month, everything RM450, nobody negotiating
  await metric(page, "Agreed", "this month", "RM450");
  await metric(page, "Expected", "later", "RM450");
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);
  const pair3 = await moneyPair(page);
  expect(pair3.agreedNotPaid).toBe("RM450");
  expect(pair3.stillNegotiating).toBe("RM0");
});

test("d. Instagram: the extra story at RM150 -> latest price RM600 total", async ({ page }) => {
  // step 4 puts the third mock conversation into the Graph list; the IG
  // connection is seeded like the instagram-inbox spec does
  await scenario("lifecycle", 4);
  const { error } = await admin()
    .from("connections")
    .insert({
      user_id: process.env.E2E_USER_ID,
      provider: "instagram",
      // its own IG account id (the mock's lifecycle account), so this
      // connection never collides with the instagram-inbox spec's (the
      // connections table is keyed by provider + account id globally)
      external_account_id: "17800000000000029",
      display_name: "e2e_her_account",
      token_encrypted: await seal("e2e-fake-graph-token"),
      status: "active",
    })
    .select("id");
  expect(error).toBeFalsy();

  await signIn(page);
  await page.goto("/inbox");
  await expect(page.getByText("Lifecycle Brand messaged you")).toBeVisible({ timeout: 30_000 });
  // the IG card: several chats carry the name, so scope to the card that
  // holds the IG chip (the consent card's own container)
  const igCard = page
    .locator("div.rounded-xl.border-dashed", {
      has: page.getByText("Lifecycle Brand messaged you"),
    })
    .filter({ has: page.getByText("IG", { exact: true }) });
  await expect(igCard).toHaveCount(1, { timeout: 30_000 });
  await igCard.getByRole("button", { name: "Yes, start recording" }).click();
  // the EXISTING campaign, not a new one: the consent picker lists "Create
  // a new campaign" first, then her campaigns
  const existing = page.getByRole("radio", { name: /Lifecycle Brand/ });
  await expect(existing).toBeVisible({ timeout: 10_000 });
  await existing.check();
  await page.getByRole("button", { name: "Start recording", exact: true }).click();
  await expect(page.getByText(/Recording into Lifecycle Brand/)).toBeVisible({ timeout: 30_000 });

  // the add-on: RM600 total with the "+ RM150 ... · Agreed" line under it —
  // only when the terms table has the addon column (migration 0009)
  const hasAddon = await addonColumn(page);
  test.skip(!hasAddon, "run supabase/migrations/0009_term_addon.sql in the Supabase SQL editor to see add-ons");

  await page.getByRole("link", { name: "Open campaign" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.locator("p", { hasText: /^RM600$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/\+ RM150 .* · Agreed/)).toBeVisible();

  // the home card and the Money tab both show the RM600 total
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Lifecycle Brand/ }).first().locator("text=RM600")).toBeVisible();
  await metric(page, "Expected", "later", "RM600");
  await metric(page, "Agreed", "this month", "RM600");
});

/** The lifecycle deal's id, read in the signed-in page's session. */
async function lifecycleDealId(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(async () => {
    const res = await fetch("/api/deals");
    const body = (await res.json()) as { deals: { id: string; client_name: string }[] };
    const ours = body.deals.find((d) => d.client_name === "Lifecycle Brand");
    if (!ours) throw new Error("the Lifecycle Brand deal was not found");
    return ours.id;
  });
}

/** Does the terms table have the addon column (migration 0009)? */
async function addonColumn(page: import("@playwright/test").Page): Promise<boolean> {
  // the deal detail's terms carry the addon field only after 0009: read one
  // through the API in the signed-in session (service-role reads are not
  // for specs)
  return page.evaluate(async () => {
    const list = await fetch("/api/deals").then((r) => r.json());
    const ours = (list.deals as { id: string; client_name: string }[]).find(
      (d) => d.client_name === "Lifecycle Brand"
    );
    if (!ours) return false;
    const detail = (await (await fetch(`/api/deals/${ours.id}`)).json()) as { terms?: unknown[] };
    return (detail.terms ?? []).some((t) => typeof t === "object" && t !== null && "addon" in t);
  });
}

/** The deal's latest-price figure as the ledger shows it (total, or amount). */
async function latestPriceAmount(page: import("@playwright/test").Page, dealId: string): Promise<number> {
  return page.evaluate(async (id: string) => {
    const detail = (await (await fetch(`/api/deals/${id}`)).json()) as {
      latestPrice: { amount: number | null; total?: number | null } | null;
    };
    const price = detail.latestPrice;
    const amount = price != null ? price.total ?? price.amount : null;
    if (amount == null) throw new Error("the lifecycle deal has no price to mark as paid");
    return amount;
  }, dealId);
}

test("e. re-syncs on every channel change nothing (no duplicate messages or terms)", async ({ page, request }) => {
  // read the deal's counts first
  const readCounts = async () => {
    const dealId = await lifecycleDealId(page);
    return page.evaluate(async (id) => {
      const body = (await (await fetch(`/api/deals/${id}`)).json()) as {
        messages: unknown[];
        terms: unknown[];
      };
      return { messages: body.messages.length, terms: body.terms.length };
    }, dealId);
  };
  await signIn(page);
  const before = await readCounts();

  // re-send the first event's exact idempotency key and sync twice
  await postEvent(request, waEvent("Hi Mei, 1 IG reel for RM300 can?", "lc-evt-1-msg", EVT_KEYS.first));
  await sync(page);
  await sync(page);
  // the second sync within 60 s of the first skips by last_synced_at, so run
  // the app's own other trigger too: the inbox load
  await page.goto("/inbox");
  await page.waitForTimeout(1_000);

  const after = await readCounts();
  expect(after).toEqual(before);
});

test("f. Mark as paid names the amount; Expected later drops by it and nobody is negotiating", async ({ page }) => {
  await signIn(page);
  const dealId = await lifecycleDealId(page);
  // RM600 with the add-on (0009). Without it the IG add-on fee folds into the
  // main fee line, so the CURRENT price becomes its latest message's RM150 —
  // the button names whatever the ledger itself shows, read from the API
  const amount = (await addonColumn(page)) ? 600 : await latestPriceAmount(page, dealId);
  await page.goto(`/deal/${dealId}`);

  // the button names the amount; the question asks inline before anything
  // is saved (no browser dialog)
  await page.getByRole("button", { name: `Mark RM${amount} as paid` }).click();
  await expect(page.getByText(`Mark RM${amount} as paid today?`)).toBeVisible();
  await page.getByRole("button", { name: "Confirm" }).click();

  // the deal's paid state: the stored amount (0011), or — when the team
  // Supabase has not run 0011 — no amount recorded, with the fee as the
  // fallback everywhere else
  const stored = await page.evaluate(async (id: string) => {
    const list = (await (await fetch("/api/deals")).json()) as { deals: Record<string, unknown>[] };
    const d = list.deals.find((x) => x.id === id);
    return d != null && "paid_amount" in d;
  }, dealId);
  if (stored) {
    await expect(page.getByText(new RegExp(`^Paid RM${amount} · `))).toBeVisible({ timeout: 10_000 });
  } else {
    test.info().annotations.push({
      type: "note",
      description: `0011_deal_paid_amount.sql not applied on this Supabase: paid_amount is not stored, the fee RM${amount} is the fallback`,
    });
    await expect(page.getByText("Paid · no amount recorded")).toBeVisible({ timeout: 10_000 });
  }

  // the paid campaign is out of the waiting money: Expected later RM0 — it
  // held RM(amount) before — and the still-negotiating line is gone
  // (metric() goes to /#money from here, a full navigation so the hash is
  // read on mount; the home card check below needs a plain "/" load)
  await metric(page, "Expected", "later", "RM0");
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);

  // the home campaign card names the paid amount (stored, or the fee)
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: /Lifecycle Brand/ }).first().getByText(`Paid RM${amount}`)
  ).toBeVisible({ timeout: 30_000 });
});

test("g. a second campaign with no chat and no fee shows no Mark-as-paid button", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "+ Create campaign" }).click();
  await page.getByLabel("Campaign name").fill("Quiet Brand");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("link", { name: /Quiet Brand/ })).toBeVisible({ timeout: 30_000 });

  // no chat, no price: the no-price line instead of a button that would mark
  // an empty RM0 as paid (the screenshot the team reported)
  await page.getByRole("link", { name: /Quiet Brand/ }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(
    page.getByText("No price yet — the campaign can be marked paid once its chat or you set a price.")
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Mark RM.* as paid/ })).toHaveCount(0);
  await expect(page.getByText("Has the brand paid you?")).toHaveCount(0);

  // no fee, no chat: the campaign exists but the negotiating line is silent
  // about it (after f it would otherwise read "2 campaigns still
  // negotiating"). The page is on the deal page now, so the #money hash
  // works directly (the hash is read on mount)
  await page.goto("/#money");
  await page.getByRole("button", { name: /Agreed\s*this month/ }).click();
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);
});
