import { expect, test, type Locator, type Page } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Phone layout at 375 × 812: the campaign name is shown whole, the small
 * controls have 44 × 44 px tap areas, and no page scrolls sideways. One
 * imported chat (ILMU mocked), deleted at the end; the throwaway user is
 * deleted in teardown.
 */
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 375, height: 812 } });

const NAME = "ZZ Phone Layout Check 01";
const chat = [
  "12/01/26, 10:02 AM - Aina Lumi: Would you do 1 Instagram reel? Budget RM500.",
  "12/01/26, 10:15 AM - Mei: ok can, RM500 for 1 reel",
].join("\n");
let dealPath: string;

async function expectTapArea(target: Locator, what: string) {
  await expect(target, what).toBeVisible();
  const box = await target.boundingBox();
  expect(box, what).not.toBeNull();
  expect(box!.width, `${what} width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${what} height`).toBeGreaterThanOrEqual(44);
}

async function expectNoSideScroll(page: Page, what: string) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(scroll, `${what} scrolls sideways`).toBeLessThanOrEqual(width);
}

test("a. the deal page shows the whole campaign name and 44 px tap areas", async ({ page }) => {
  await signIn(page);
  await page.goto("/import");
  await page.getByLabel("Client / brand name").fill(NAME);
  await page.getByLabel("Where is this chat from?").selectOption("whatsapp");
  await page.getByLabel("Your name in this chat").fill("Mei");
  await page.getByLabel("Or paste the chat text").fill(chat);
  await page.getByRole("button", { name: "Build the campaign ledger" }).click();
  await expect(page).toHaveURL(/\/deal\/.+/, { timeout: 30_000 });
  dealPath = new URL(page.url()).pathname;

  const heading = page.getByRole("heading", { name: NAME });
  await expect(heading).toBeVisible({ timeout: 30_000 });
  const fits = await heading.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits, "the campaign name is cut off").toBe(true);

  await expectTapArea(page.getByRole("link", { name: "Back to all campaigns" }), "Back");
  await expectTapArea(page.getByRole("button", { name: "Rename campaign" }), "Rename");
  await expectTapArea(page.getByRole("button", { name: "Delete", exact: true }), "Delete");
  await expectTapArea(page.getByRole("button", { name: "EN", exact: true }), "EN");
  await expectTapArea(page.getByRole("button", { name: "中文", exact: true }), "中文");
  await expectTapArea(page.getByRole("button", { name: "Edit", exact: true }).first(), "Edit");
  await expectTapArea(page.getByRole("button", { name: "Choose", exact: true }), "Choose");
  await expectTapArea(page.getByRole("button", { name: /^Delete all of / }), "Delete all");
  await expectNoSideScroll(page, "the deal page");

  // the picker's checkboxes are named, not "on"
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Select all messages" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Select message from Client, / })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  // the edit form's fields are named
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  for (const name of ["Term type", "What was agreed", "Status", "Amount in RM"]) {
    await expect(page.getByLabel(name, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("b. Undo on a paid campaign has a 44 px tap area", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);
  const mark = page.getByRole("button", { name: /^Mark .+ as paid$/ });
  await expect(mark).toBeVisible({ timeout: 30_000 });
  await mark.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible({ timeout: 10_000 });
  await expectTapArea(undo, "Undo");
  await undo.click();
  await expect(mark).toBeVisible({ timeout: 10_000 });
});

test("c. the home page controls have 44 px tap areas and nothing scrolls sideways", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: new RegExp(NAME) })).toBeVisible({ timeout: 30_000 });

  await expectTapArea(page.getByRole("button", { name: "Search", exact: true }), "Search");
  await expectTapArea(page.getByRole("button", { name: "Filter campaigns" }), "Filter");
  await expectTapArea(page.getByRole("button", { name: "Sign out" }), "Sign out");
  await expectTapArea(page.getByRole("button", { name: "+ Create campaign" }), "+ Create campaign");
  await expectTapArea(page.getByRole("button", { name: "EN", exact: true }), "EN");
  await expectTapArea(page.getByRole("button", { name: "中文", exact: true }), "中文");
  await expectNoSideScroll(page, "the home page");

  // the app filter offers Other (paste, screenshots, Xiaohongshu)
  await page.getByRole("button", { name: "Filter campaigns" }).click();
  await expect(page.getByRole("button", { name: "Other", exact: true })).toBeVisible();

  await page.goto("/inbox");
  await expect(page.locator("main")).toBeVisible({ timeout: 30_000 });
  await expectNoSideScroll(page, "the inbox");
});

test("d. the login page does not scroll sideways", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("main")).toBeVisible({ timeout: 30_000 });
  await expectNoSideScroll(page, "the login page");
});

test("e. clean up: delete the campaign", async ({ page }) => {
  await signIn(page);
  await page.goto(dealPath);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 10_000 });
});
