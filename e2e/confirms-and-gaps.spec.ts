import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The deletes ask on the page (Confirm / Cancel), never with a browser
 * dialog; the gap line follows the language; the pages say "campaign".
 * One imported chat with two month-long holes (ILMU mocked); everything is
 * written by the throwaway user and deleted with it in teardown.
 */
test.describe.configure({ mode: "serial" });

// the Task 1 chat: month-first lines, 12/05 is 5 December
const chat = [
  "10/20/26, 10:02 AM - Aina Lumi: Would you do 1 Instagram reel? Budget RM500.",
  "10/20/26, 10:15 AM - Mei: For 1 reel my rate is RM800.",
  "11/15/26, 3:25 PM - Aina Lumi: Payment within 14 days after posting.",
  "12/05/26, 9:10 AM - Aina Lumi: Can we also get the raw files?",
].join("\n");
let dealPath: string;

/** counts every browser dialog the page opens; each one fails the test */
function countDialogs(page: Page) {
  const seen = { n: 0 };
  page.on("dialog", (d) => {
    seen.n += 1;
    d.dismiss();
  });
  return seen;
}

test("a. the gap line reads in English dates, and in 中文 with no English words", async ({ page }) => {
  await signIn(page);
  await page.goto("/import");
  await page.getByLabel("Client / brand name").fill("ZZ Confirm Check");
  await page.getByLabel("Where is this chat from?").selectOption("whatsapp");
  await page.getByLabel("Your name in this chat").fill("Mei");
  await page.getByLabel("Or paste the chat text").fill(chat);
  await page.getByRole("button", { name: "Build the campaign ledger" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  dealPath = new URL(page.url()).pathname;

  await expect(page.getByRole("link", { name: "Back to all campaigns" })).toBeVisible();
  await expect(page.getByText("20 Oct 2026 → 15 Nov 2026 (26 days with no messages)")).toBeVisible();
  await expect(page.getByText("15 Nov 2026 → 5 Dec 2026 (20 days with no messages)")).toBeVisible();
  await expect(page.getByText("Part of this campaign may be on another app.")).toBeVisible();

  await page.getByRole("button", { name: "中文", exact: true }).click();
  // the amber gap box: one bold line per hole
  const gaps = page.locator("div.border-amber-300 span.font-semibold");
  await expect(gaps).toHaveCount(2);
  await expect(gaps.first()).toHaveText("2026年10月20日 → 2026年11月15日（26 天没有信息）");
  for (const line of await gaps.allTextContents()) expect(line).not.toMatch(/[A-Za-z]/);
  await page.getByRole("button", { name: "EN", exact: true }).click();
});

test("b. deleting one message asks on the page; Cancel keeps it, Confirm deletes it", async ({ page }) => {
  await signIn(page);
  const dialogs = countDialogs(page);
  await page.goto(dealPath);
  await expect(page.getByText("4 messages").first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Choose", exact: true }).click();
  // [0] is Select all, [1] the first message
  await page.getByRole("checkbox").nth(1).check();
  await page.getByRole("button", { name: "Delete 1 selected" }).click();
  const question = page.getByText("Delete 1 message(s) and the terms taken from them? This cannot be undone.");
  await expect(question).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByText("4 messages").first()).toBeVisible();

  await page.getByRole("button", { name: "Delete 1 selected" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("3 messages").first()).toBeVisible({ timeout: 10_000 });
  expect(dialogs.n).toBe(0);
});

test("c. deleting an item asks on the page; Cancel keeps it, Confirm deletes it", async ({ page }) => {
  await signIn(page);
  const dialogs = countDialogs(page);
  await page.goto(dealPath);
  await expect(page.getByText("3 messages").first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: /^Delete all of / }).click();
  const question = page.getByText(/\(3 messages\) and the terms taken from it\? This cannot be undone\./);
  await expect(question).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByText("3 messages").first()).toBeVisible();

  await page.getByRole("button", { name: /^Delete all of / }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("0 messages").first()).toBeVisible({ timeout: 10_000 });
  expect(dialogs.n).toBe(0);
});

test("d. deleting the campaign asks on the page; Cancel keeps it, Confirm deletes it", async ({ page }) => {
  await signIn(page);
  const dialogs = countDialogs(page);
  await page.goto(dealPath);
  await expect(page.getByText("ZZ Confirm Check").first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const question = page.getByText("Delete this campaign and its chat? This cannot be undone.");
  await expect(question).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${dealPath}$`));

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 10_000 });
  await expect(page.getByRole("link", { name: /ZZ Confirm Check/ })).toHaveCount(0);
  expect(dialogs.n).toBe(0);

  // a deleted campaign's page says so, in campaign words
  await page.goto(dealPath);
  await expect(page.getByText("This campaign was not found, or it belongs to another account.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "← All campaigns" })).toBeVisible();
});

test("e. the login page says campaigns", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("Your campaigns are private to your account.")).toBeVisible();
  await expect(page.getByText("Your deals are private to your account.")).toHaveCount(0);
});
