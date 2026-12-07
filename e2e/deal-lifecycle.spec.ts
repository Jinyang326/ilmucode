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
 *
 * Nothing here is skipped mid-story. A check that needs a migration the team
 * Supabase has not run yet (0009 term add-ons, 0010 the inbox dedupe, 0011
 * the stored paid amount) runs when the migration is there; otherwise the
 * test adds a "needs-migration" annotation and asserts what the app really
 * shows without it — so the WeChat and Instagram legs and every later
 * assertion always run, and a green suite always proves the multi-platform
 * story. afterAll prints one summary line of which migration-dependent
 * checks ran and which were annotated.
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

/**
 * The later migrations the team Supabase has applied, probed once in beforeAll
 * (a select naming the column fails while the column does not exist). Tests
 * branch on these only to pick which REAL behaviour to assert — never to
 * skip the rest of the story.
 */
const MIGRATIONS = { termAddon: false, inboxDedupe: false, paidAmount: false };

/** The migration-dependent checks that ran / were annotated, for the summary line. */
const RAN: string[] = [];
const ANNOTATED: string[] = [];

async function columnExists(table: "terms" | "inbox_items" | "deals", column: string): Promise<boolean> {
  const { error } = await admin().from(table).select(column).limit(1);
  return !error;
}

/**
 * The RM figures the home card, the Money tab and the paid button show after
 * the Instagram leg — one helper for both migration states, so the later
 * tests can never drift from what test d really produced. With 0009 the
 * price is the agreed RM450 main fee plus the agreed RM150 add-on (RM600);
 * without it the add-on fee saves as the main fee line, so its RM150 is the
 * latest price (the documented fallback).
 */
function figures() {
  const price = MIGRATIONS.termAddon ? "RM600" : "RM150";
  return { price };
}

/**
 * The Money tab's box labels follow the range now, so "Agreed" reads
 * "Agreed · Dec 2026" — the same local month-year the page formats. Computed
 * at run time so the spec never hardcodes today's date.
 */
const monthLabel = (d: Date) => d.toLocaleDateString("en", { month: "short", year: "numeric" });
const THIS_MONTH = monthLabel(new Date());
const LAST_MONTH = monthLabel(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1));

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
  // her rate lands a moment after the first message, and minutes (not days)
  // ago so the whole story sits in the current month whatever day the suite
  // runs (the mock's history timestamps follow the same rule)
  return signedEvent(
    "whatsapp.message.sent",
    {
      phone_number_id: PHONE_NUMBER_ID,
      conversation: { id: KAPSO_CONV_ID, phone_number: PEER_PHONE, contact_name: PEER_NAME },
      message: { id, timestamp: String(Math.floor(Date.now() / 1000) - 600 + 100), text: { body: text } },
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

/**
 * Open the Money tab on a FULL page load: the app reads the #money hash only
 * on mount, so a same-document hash change from "/" (already home) would
 * leave the campaigns view showing.
 */
async function openMoney(page: import("@playwright/test").Page) {
  if (new URL(page.url()).pathname === "/") {
    await page.goto("/#money");
    await page.reload();
  } else {
    await page.goto("/#money");
  }
}

/** One Money metric box's big number (it settles once the cards load). */
async function metric(page: import("@playwright/test").Page, first: string, second: string, value: string) {
  await openMoney(page);
  const box = page.getByRole("button", { name: new RegExp(`${first}\\s*${second}`, "i") });
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box.locator("span").last()).toHaveText(value, { timeout: 30_000 });
}

/**
 * The Money tab's chip bar: the preset chips share wording with the box's
 * second label (This month), so pick the chip by its pressed state inside
 * the range group instead.
 */
function rangeChip(page: import("@playwright/test").Page, name: string) {
  return page.getByRole("group", { name: "Date range" }).getByRole("button", { name });
}

/** The "Agreed, not paid" and "Still negotiating" RM pair (Expected metric only). */
async function moneyPair(page: import("@playwright/test").Page) {
  await openMoney(page);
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
  [MIGRATIONS.termAddon, MIGRATIONS.inboxDedupe, MIGRATIONS.paidAmount] = await Promise.all([
    columnExists("terms", "addon"),
    columnExists("inbox_items", "external_id"),
    columnExists("deals", "paid_amount"),
  ]);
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
  // the one-line migration summary, so a reader of the e2e output sees which
  // migration-dependent checks really ran here and which were only annotated
  console.log(
    `lifecycle e2e · migration-dependent checks — ran: ${RAN.join(", ") || "none"}; ` +
      `annotated needs-migration: ${ANNOTATED.join(", ") || "none"}`
  );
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
  await metric(page, "Agreed", THIS_MONTH, "RM0");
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
  await postEvent(request, waEvent("budget tight, RM450 final?", "lc-wa-2", EVT_KEYS.counter, Math.floor(Date.now() / 1000) - 600 + 160));
  await signIn(page);
  await page.getByRole("link", { name: /Lifecycle Brand/ }).first().click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  // Latest price RM450 pending, with the earlier prices on the history line
  await expect(page.locator("p", { hasText: /^RM450$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/RM300 → RM500 → RM450/)).toBeVisible();

  // the Money tab: still nothing agreed, RM450 now the waiting figure
  await metric(page, "Agreed", THIS_MONTH, "RM0");
  await metric(page, "Expected", "later", "RM450");
  await expect(page.getByText("1 campaign still negotiating")).toBeVisible();
});

test("c. WeChat: the 'ok can RM450, post by 15 Dec' note -> the SAME campaign, the RM450 fee agreed", async ({ page }) => {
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
  // (connection_id, external_id) dedupes the racing inserts even when both
  // syncs read the feed before either saves its cursor. Without it the race
  // can leave two notes: the inbox offers no dismiss for a WeChat note (only
  // File it / Close), so the duplicate rows are cleared with the
  // service-role client and the dedupe check is annotated — the rest of the
  // story runs on regardless
  const noteIds = async () =>
    page.evaluate(async () => {
      const body = (await (await fetch("/api/inbox")).json()) as { items: { id: string }[] };
      return body.items.map((i) => i.id);
    });
  await page.waitForTimeout(2_000); // let the racing syncs' inserts land
  const ids = await noteIds();
  if (MIGRATIONS.inboxDedupe) {
    RAN.push("0010 concurrent-syncs dedupe");
    expect(ids).toHaveLength(1);
  } else {
    ANNOTATED.push("0010 concurrent-syncs dedupe");
    test.info().annotations.push({
      type: "needs-migration",
      description:
        "run supabase/migrations/0010_inbox_item_external_id.sql in the Supabase SQL editor to prove the concurrent-syncs dedupe",
    });
    if (ids.length > 1) {
      // the duplicate the racing syncs left (the inbox has no dismiss for a
      // WeChat note): delete it the way the user cannot
      const { error: delErr } = await admin()
        .from("inbox_items")
        .delete()
        .eq("user_id", process.env.E2E_USER_ID)
        .in("id", ids.slice(1));
      expect(delErr).toBeFalsy();
      await page.reload();
    }
  }

  // the WeChat note is filed into the EXISTING campaign, not a new one:
  // the picker's top row is "Start a new campaign", her campaign sits below
  const noteCard = page.locator("button", { hasText: "WeChat note" });
  await expect(noteCard).toHaveCount(1, { timeout: 30_000 });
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
  await expect.poll(async () => (await noteIds()).length, { timeout: 30_000 }).toBe(0);

  // still ONE campaign, and the note is her yes to the RM450 counter: the
  // latest price is the agreed RM450
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Lifecycle Brand/ })).toHaveCount(1);
  await page.getByRole("link", { name: /Lifecycle Brand/ }).first().click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  await expect(page.locator("p", { hasText: /^RM450$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("span", { hasText: /^Agreed$/ }).first()).toBeVisible();

  // the note's deadline is recorded on the ledger. It stays open until the
  // other side says yes too — her Instagram ok-can in test d settles it
  await expect(page.getByText("Post by 15 Dec").first()).toBeVisible();

  // the deal summary's Agreed list holds the RM450 line (the description
  // already carries the number, so it reads "RM450 fee")
  const dealSummary = page.locator("div.rounded-xl").filter({ hasText: "Deal summary" });
  await expect(dealSummary.getByText("RM450 fee")).toBeVisible({ timeout: 30_000 });

  // the Money tab: agreed this month, everything RM450, nobody negotiating
  await metric(page, "Agreed", THIS_MONTH, "RM450");
  await metric(page, "Expected", "later", "RM450");
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);
  const pair3 = await moneyPair(page);
  expect(pair3.agreedNotPaid).toBe("RM450");
  expect(pair3.stillNegotiating).toBe("RM0");
});

test("c2. editing the fee: 'abc' is refused with no request; RM700 reads and saves", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await page.getByRole("link", { name: /Lifecycle Brand/ }).first().click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });

  // open Edit on the agreed fee row; every patch to a term is a PATCH, so
  // refusing "abc" means none may leave the browser. A term card has the
  // coloured left border; the latest-price block above it also reads
  // "RM450 fee" but has no Edit button
  const termCard = (text: string) => page.locator('div[class*="border-l-[3px]"]', { hasText: text }).first();
  const feeCard = termCard("RM450 fee");
  await expect(feeCard).toBeVisible({ timeout: 30_000 });
  await feeCard.getByRole("button", { name: "Edit" }).click();
  const editingCard = page.locator("div.rounded-lg.border").filter({
    has: page.getByRole("button", { name: "Save" }),
  });
  let patched = false;
  page.on("request", (r) => {
    if (r.method() === "PATCH" && /\/api\/deals\/.+\/terms\//.test(r.url())) patched = true;
  });

  // text in the amount box: the inline error, and no PATCH left the page
  await editingCard.getByPlaceholder("RM (blank = none)").fill("abc");
  await editingCard.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Enter the amount in numbers, e.g. 700")).toBeVisible();
  expect(patched).toBe(false);

  // RM700 reads: the card's amount is RM700 (its description still reads
  // "RM450 fee", and the latest-price block shows both too)
  await editingCard.getByPlaceholder("RM (blank = none)").fill("RM700");
  await editingCard.getByRole("button", { name: "Save" }).click();
  await expect(termCard("RM700")).toBeVisible({ timeout: 10_000 });

  // put the story's price back, so the later tests keep their figures
  const back = termCard("RM700");
  await back.getByRole("button", { name: "Edit" }).click();
  const backCard = page.locator("div.rounded-lg.border").filter({
    has: page.getByRole("button", { name: "Save" }),
  });
  await backCard.getByPlaceholder("RM (blank = none)").fill("450");
  await backCard.getByRole("button", { name: "Save" }).click();
  await expect(page.locator('div[class*="border-l-[3px]"]', { hasText: "RM700" })).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator("p", { hasText: /^RM450$/ }).first()).toBeVisible({ timeout: 10_000 });
});

test("d. Instagram: the extra story at RM150 -> the SAME campaign, the RM150 fee in the ledger", async ({ page }) => {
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

  // the whole Instagram leg runs; only the RM600 total and the "+ RM150"
  // line under it need the addon column (migration 0009)
  await page.getByRole("link", { name: "Open campaign" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  // the RM150 fee term is in the ledger — an agreed add-on with 0009, the
  // latest main fee without it
  await expect(page.getByText("RM150 fee").first()).toBeVisible({ timeout: 30_000 });

  // her Instagram ok-can is also the later message that settles the WeChat
  // note's deadline: the term the page's own API returns is agreed now
  const deadlineAgreed = await page.evaluate(async (name: string) => {
    const list = (await (await fetch("/api/deals")).json()) as { deals: { id: string; client_name: string }[] };
    const ours = list.deals.find((x) => x.client_name === name);
    if (!ours) return false;
    const detail = (await (await fetch(`/api/deals/${ours.id}`)).json()) as {
      terms: { kind: string; description: string; status: string }[];
    };
    return detail.terms.some(
      (t) => t.kind === "deadline" && /Post by 15 Dec/.test(t.description) && t.status === "agreed"
    );
  }, PEER_NAME);
  expect(deadlineAgreed).toBe(true);

  const fig = figures();
  if (MIGRATIONS.termAddon) {
    RAN.push("0009 add-on total");
    // RM600 total with the "+ RM150 ... · Agreed" line under it
    await expect(page.locator("p", { hasText: /^RM600$/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/\+ RM150 .* · Agreed/)).toBeVisible();
  } else {
    ANNOTATED.push("0009 add-on total");
    test.info().annotations.push({
      type: "needs-migration",
      description:
        "run supabase/migrations/0009_term_addon.sql in the Supabase SQL editor to see the RM600 add-on total and its + RM150 line",
    });
    // the documented fallback: without the addon column the add-on fee saves
    // as the main fee line, so its RM150 is the latest price — the agreed
    // one, with the whole negotiation as its history
    await expect(page.locator("p", { hasText: /^RM150$/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/RM300 → RM500 → RM450 → RM150/)).toBeVisible();
  }

  // still the ONE campaign (the third channel went into it), and the home
  // card and the Money tab both show the same figure
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Lifecycle Brand/ })).toHaveCount(1);
  await expect(page.getByRole("link", { name: /Lifecycle Brand/ }).first().getByText(fig.price)).toBeVisible();
  await metric(page, "Expected", "later", fig.price);
  await metric(page, "Agreed", THIS_MONTH, fig.price);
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
  // the button names whatever the ledger itself shows — the same figure the
  // Money tab proved in test d: the RM600 total with the add-on (0009), or
  // the RM150 the collapsed fee line landed on without it
  const { price } = figures();
  await page.goto(`/deal/${dealId}`);

  // the button names the amount; the question asks inline before anything
  // is saved (no browser dialog)
  await page.getByRole("button", { name: `Mark ${price} as paid` }).click();
  await expect(page.getByText(`Mark ${price} as paid today?`)).toBeVisible();
  await page.getByRole("button", { name: "Confirm" }).click();

  // the deal's paid state: the stored amount (0011), or — when the team
  // Supabase has not run 0011 — no amount recorded, with the fee as the
  // fallback everywhere else
  if (MIGRATIONS.paidAmount) {
    RAN.push("0011 stored paid amount");
    await expect(page.getByText(new RegExp(`^Paid ${price} · `))).toBeVisible({ timeout: 10_000 });
  } else {
    ANNOTATED.push("0011 stored paid amount");
    test.info().annotations.push({
      type: "needs-migration",
      description:
        "run supabase/migrations/0011_deal_paid_amount.sql in the Supabase SQL editor to store the paid amount",
    });
    await expect(page.getByText("Paid · no amount recorded")).toBeVisible({ timeout: 10_000 });
  }

  // the paid campaign is out of the waiting money: Expected later RM0 — it
  // held the figure before — and the still-negotiating line is gone
  // (metric() goes to /#money from here, a full navigation so the hash is
  // read on mount; the home card check below needs a plain "/" load)
  await metric(page, "Expected", "later", "RM0");
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);

  // the home campaign card names the paid amount (stored, or the fee)
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: /Lifecycle Brand/ }).first().getByText(`Paid ${price}`)
  ).toBeVisible({ timeout: 30_000 });
});

test("f2. after Mark as paid and a later fee edit, the Received box and donut agree", async ({ page }) => {
  await signIn(page);
  const dealId = await lifecycleDealId(page);
  const { price } = figures();
  await page.goto(`/deal/${dealId}`);

  // she later re-prices the work (an RM1000 edit): the payment already made
  // is what it is — the donut must follow the stored paid amount, like its box
  // the ledger's term card (the left status bar marks it): once the campaign is
  // paid, the first "RM450 fee" box on the page is the latest-price block,
  // which has no Edit button
  const termCard = (text: string) => page.locator('div[class*="border-l-[3px]"]', { hasText: text }).first();
  const feeCard = termCard("RM450 fee");
  await expect(feeCard).toBeVisible({ timeout: 30_000 });
  await feeCard.getByRole("button", { name: "Edit" }).click();
  const editingCard = page.locator("div.rounded-lg.border").filter({
    has: page.getByRole("button", { name: "Save" }),
  });
  await editingCard.getByPlaceholder("RM (blank = none)").fill("1000");
  await editingCard.getByRole("button", { name: "Save" }).click();
  // the fee row shows the new amount (the latest price above it is the fee
  // plus the agreed add-on, so it is not RM1,000 itself)
  await expect(termCard("RM1,000")).toBeVisible({ timeout: 10_000 });

  // the Money tab: the Received box and the Received donut's total show the
  // SAME amount — what was actually paid, not the re-priced fee. Without 0011
  // there is no stored paid amount, so the fee is the fallback both places
  const expected = MIGRATIONS.paidAmount ? price : MIGRATIONS.termAddon ? "RM1,150" : "RM1,000";
  await openMoney(page);
  const box = page.getByRole("button", { name: new RegExp(`Received\\s*${THIS_MONTH}`) });
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box.locator("span").last()).toHaveText(expected, { timeout: 30_000 });
  await box.click();
  // the donut: Total in the middle, the campaign's slice amount in the legend
  const donut = page.locator("div.rounded-xl", { has: page.getByText(`Received · ${THIS_MONTH} · by campaign`) });
  await expect(donut.getByText("Total")).toBeVisible({ timeout: 30_000 });
  await expect(donut.locator("span", { hasText: /^RM/ }).first()).toHaveText(expected);
  await expect(donut.getByText(expected).last()).toBeVisible();

  // put the ledger back the way the story left it, for the tests after this
  await page.goto(`/deal/${dealId}`);
  const back = termCard("RM1,000");
  await back.getByRole("button", { name: "Edit" }).click();
  const backCard = page.locator("div.rounded-lg.border").filter({
    has: page.getByRole("button", { name: "Save" }),
  });
  await backCard.getByPlaceholder("RM (blank = none)").fill("450");
  await backCard.getByRole("button", { name: "Save" }).click();
  await expect(page.locator('div[class*="border-l-[3px]"]', { hasText: "RM1,000" })).toHaveCount(0, { timeout: 10_000 });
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
  await page.getByRole("button", { name: new RegExp(`Agreed\\s*${THIS_MONTH}`) }).click();
  await expect(page.getByText(/still negotiating/)).toHaveCount(0);
});

test("h. the Money tab follows the range", async ({ page }) => {
  await signIn(page);
  const { price } = figures();

  // This month: the payment from test f is Received (paid today, this month)
  await metric(page, "Received", THIS_MONTH, price);
  // a fresh #money load defaults the donut to Agreed, so select Received
  await page.getByRole("button", { name: new RegExp(`Received\\s*${THIS_MONTH}`) }).click();
  await expect(page.getByText(`Received · ${THIS_MONTH} · by campaign`)).toBeVisible();

  // Last month shows RM0 — nothing was paid last month — and the donut keeps
  // its empty wording
  await rangeChip(page, "Last month").click();
  const box = page.getByRole("button", { name: new RegExp(`Received\\s*${LAST_MONTH}`) });
  await expect(box.locator("span").last()).toHaveText("RM0", { timeout: 30_000 });
  await expect(page.getByText(`Received · ${LAST_MONTH} · by campaign`)).toBeVisible();
  await expect(page.getByText("Nothing marked as paid in this range")).toBeVisible();

  // the range lives in the URL: a reload keeps Last month
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp(`Received\\s*${LAST_MONTH}`) }).locator("span").last()).toHaveText("RM0", {
    timeout: 30_000,
  });

  // back to This month, the payment is there again; Money has no search box
  await rangeChip(page, "This month").click();
  await expect(page.getByRole("button", { name: new RegExp(`Received\\s*${THIS_MONTH}`) }).locator("span").last()).toHaveText(
    price,
    { timeout: 30_000 }
  );
  await expect(page.getByLabel("Search campaigns")).toHaveCount(0);
});
