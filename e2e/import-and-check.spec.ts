import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { signIn } from "./helpers";

/**
 * The main signed-in journey on the throwaway account: import a pasted chat
 * (ILMU mocked), edit a term, delete the deal. Steps a–c are serial tests so each gets its own timeout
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
  await page.getByLabel("Your name in this chat").fill("Me");
  await page.getByLabel("Or paste the chat text").fill(chatText);
  await page.getByRole("button", { name: "Build the campaign ledger" }).click();

  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  dealPath = new URL(page.url()).pathname;
  await expect(page.getByText("SampleBrand").first()).toBeVisible();
  // the ledger shows the RM500 fee term and the XHS video term (client and
  // creator both named the price, so the fee term appears twice)
  await expect(page.getByText("RM500 fee").first()).toBeVisible();
  await expect(page.getByText("1 XHS video").first()).toBeVisible();
});

test("b. edit a term, reload, the change is still there", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  // mark the fee agreed through the page's Edit control (terms are on the
  // deal page since the mobile redesign; no Ledger tab to open first).
  // The fee term lives in one TermCard: scope to the card element so the
  // Edit button is unambiguous (the deal summary also shows "RM500 fee")
  // the fee term's card: find it by its text, then its Edit link-button
  const termCard = page.locator("div.rounded-lg", { hasText: "RM500 fee" }).first();
  await termCard.getByRole("button", { name: "Edit" }).click();
  // in edit mode the description is an input value, not text, so find the
  // editing card by its Save button; its second select is the status
  const editingCard = page.locator("div.rounded-lg.border").filter({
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
    page.locator("div.rounded-lg.border.border-l-green-600", { hasText: "RM500 fee" })
  ).toBeVisible();
});

test("b2. a failed action shows the server's message on the page, not in a dialog", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);
  await expect(page.getByText("SampleBrand").first()).toBeVisible({ timeout: 30_000 });

  // the rename request fails on the server; nothing is written
  await page.route(/\/api\/deals\/[0-9a-f-]+$/, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) })
      : route.continue()
  );
  let dialogs = 0;
  page.on("dialog", (d) => {
    dialogs += 1;
    d.dismiss();
  });
  await page.getByRole("button", { name: "Rename campaign" }).click();
  await page.getByLabel("Campaign name").fill("SampleBrand renamed");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByRole("alert").filter({ hasText: "boom" })).toBeVisible();
  expect(dialogs).toBe(0);
  await page.unroute(/\/api\/deals\/[0-9a-f-]+$/);
});

test("c. delete the deal; it is gone from the home page list", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);

  // the question is asked on the page (Confirm / Cancel), not in a dialog
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Delete this campaign and its chat? This cannot be undone.")).toBeVisible();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "BriefCheck" })).toBeVisible();
  await expect(page.getByRole("link", { name: /SampleBrand/ })).toHaveCount(0);
});
