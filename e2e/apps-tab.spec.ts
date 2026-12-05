import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The Apps tab (the third bottom tab) and the sign-out flow: the three
 * connection cards live there now — not on Campaigns — the tab is
 * addressable as #apps (its label is "Get started"), a signed-out visitor
 * is sent to /login, signing out lands on /login, and the "How BriefCheck
 * works" tour opens from the tab
 * without an account. Nothing is seeded here beyond the throwaway user;
 * the connections this run's earlier specs may have left on the account
 * do not matter, each check is scoped to what the tab itself shows.
 */

test.describe.configure({ mode: "serial" });

test("a. #apps opens the Apps tab with the three connection cards; Campaigns keeps the inbox bar only", async ({ page }) => {
  await signIn(page);
  // the app reads the #apps hash on mount, so a full page load (signIn lands
  // on /; a same-document hash change would leave Campaigns showing)
  await page.goto("/#apps");
  await page.reload();
  await expect(page.getByText("Instagram", { exact: true })).toBeVisible({ timeout: 30_000 });

  // the three connection cards, exactly as they worked on the old home block
  for (const app of ["WhatsApp Business", "WeChat"]) {
    await expect(page.getByText(app, { exact: true })).toBeVisible({ timeout: 30_000 });
  }
  // no search chips or money boxes here, and the connect buttons are present
  // (Instagram's is a link, WhatsApp's and WeChat's are buttons)
  await expect(page.getByLabel("Search campaigns")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Connect", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(2);

  // the Campaigns tab shows the inbox bar, not the connection cards
  await page.getByRole("button", { name: "Campaigns" }).click();
  await expect(page.getByText("Inbox — nothing waiting").or(page.getByText(/waiting in your inbox/))).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
});

test("b. signed out, opening / or /#apps goes to /login (no demo deal link any more)", async ({ page }) => {
  // a signed-out browser context
  await page.context().clearCookies();
  await page.goto("/#apps");
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 30_000 });

  await page.goto("/");
  await expect(page).toHaveURL(/\/login\?next=%2F/, { timeout: 30_000 });
  await expect(page.getByRole("link", { name: /Try the demo deal/ })).toHaveCount(0);
});

test("c. signing out lands on /login", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
});

test("d. the Get started tab opens the tour; it pages through five steps and ends on Connect", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation").getByRole("button", { name: "Get started" }).click();
  await page.getByRole("button", { name: /How BriefCheck works/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Connect your chat apps")).toBeVisible();
  for (let n = 0; n < 4; n++) await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByText("Know what's coming in")).toBeVisible();
  await dialog.getByRole("button", { name: "Connect my first app" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Instagram", { exact: true })).toBeVisible({ timeout: 30_000 });
});
