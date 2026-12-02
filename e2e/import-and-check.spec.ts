import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mockCalls, signIn } from "./helpers";

/**
 * The main signed-in journey on the throwaway account: import a pasted chat,
 * set a rate card, run the before-you-reply check (ILMU mocked), edit a term,
 * delete the deal. Steps a–e are serial tests so each gets its own timeout
 * budget against the dev server; everything written belongs to the throwaway
 * user and is deleted with it in teardown.
 */
test.describe.configure({ mode: "serial" });

const chatText = readFileSync(resolve(process.cwd(), "e2e/fixtures/chat.txt"), "utf8");
let dealPath: string;

test("a. import a pasted chat and land on the deal ledger", async ({ page }) => {
  await signIn(page);

  await page.goto("/import");
  await page.getByLabel("Client / brand name").fill("SampleBrand");
  await page.getByLabel("Where is this chat from?").selectOption("paste");
  await page.getByLabel("Your WhatsApp / chat display name").fill("Me");
  await page.getByLabel("Or paste the chat text").fill(chatText);
  await page.getByRole("button", { name: "Build the deal ledger" }).click();

  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  dealPath = new URL(page.url()).pathname;
  await expect(page.getByRole("heading", { name: "SampleBrand" })).toBeVisible();
  // the ledger shows the RM500 fee term and the XHS video term (client and
  // creator both named the price, so the fee term appears twice)
  await expect(page.getByText("RM500 fee").first()).toBeVisible();
  await expect(page.getByText("1 XHS video").first()).toBeVisible();
});

test("b. set a rate card item Douyin video = 300", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  await page.getByRole("button", { name: "Rate card" }).click();
  await page.getByPlaceholder("e.g. Douyin video").fill("Douyin video");
  await page.getByPlaceholder("RM").fill("300");
  // wait for the save's response: the page shows no confirmation, and the
  // check in the next step must not race ahead of it
  const rateCardSaved = page.waitForResponse(
    (r) => r.url().includes("/api/rate-card") && r.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Save rate card" }).click();
  expect((await rateCardSaved).ok()).toBeTruthy();
});

test("c. before-you-reply flags the scope change and drafts a reply", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  await page.getByRole("button", { name: "Before you reply" }).click();
  await page
    .getByLabel("Paste the client's newest message")
    .fill("Can add one Douyin video? Thursday can?");
  await page.getByRole("button", { name: "Check before you reply" }).click();

  // the banner shows a scope change and RM300 at risk
  await expect(page.getByText("RM300 of unpaid work")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/1 Douyin video → Douyin video RM300/)).toBeVisible();
  // the drafted reply text from the mock
  await expect(
    page.getByText("Sure! An extra Douyin video is RM300 — shall I add it?")
  ).toBeVisible();

  // the mock saw at least one extraction call and one reply call. No request
  // can have gone to api.ilmu.ai: the dev server is started with
  // ILMU_BASE_URL pointing only at the mock, so every model call the app
  // made — counted here — went to the mock.
  const calls = (await mockCalls()).counts;
  expect(calls.extract ?? 0).toBeGreaterThanOrEqual(1);
  expect(calls.reply ?? 0).toBeGreaterThanOrEqual(1);
});

test("d. edit a term, reload, the change is still there", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  // mark the fee agreed through the page's Edit control
  await page.getByRole("button", { name: "Ledger" }).click();
  await page
    .locator("div.rounded-xl.border", { hasText: "RM500 fee" })
    .first()
    .getByRole("button", { name: "Edit" })
    .click();
  // in edit mode the description is an input value, not text, so find the
  // editing card by its Save button; its second select is the status
  const editingCard = page.locator("div.rounded-xl.border").filter({
    has: page.getByRole("button", { name: "Save" }),
  });
  await editingCard.locator("select").nth(1).selectOption("agreed");
  const termSaved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && /\/api\/deals\/.+\/terms\//.test(r.url())
  );
  await editingCard.getByRole("button", { name: "Save" }).click();
  expect((await termSaved).ok()).toBeTruthy();

  await page.reload();
  await expect(
    page.locator("div.rounded-xl.border", { hasText: "RM500 fee" }).filter({ hasText: "agreed" })
  ).toBeVisible();
});

test("e. delete the deal; it is gone from the home page list", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "BriefCheck" })).toBeVisible();
  await expect(page.getByRole("link", { name: /SampleBrand/ })).toHaveCount(0);
});
