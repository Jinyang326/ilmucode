import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The Apps tab (the third bottom tab) and the sign-out flow: the three
 * connection cards live there now — not on Campaigns — the tab is
 * addressable as #apps, a signed-out visitor is told to sign in, and
 * signing out lands on /login, where the demo deal stays reachable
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

test("b. signed out, the Apps tab says to sign in; opening / stays as today", async ({ page }) => {
  // a signed-out browser context
  await page.context().clearCookies();
  await page.goto("/#apps");
  await page.reload();
  await expect(page.getByText("Sign in to connect your apps.")).toBeVisible({ timeout: 30_000 });
  // the page's Sign in link sits in the sentence itself (the header has one too)
  await page.getByText("Sign in to connect your apps.").getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login/);

  // opening / while signed out keeps working as today (demo deal + Sign in)
  await page.goto("/");
  const demoLink = page.getByRole("link", { name: /Try the demo deal/ });
  await expect(demoLink).toBeVisible();
});

test("c. signing out lands on /login and the demo link there opens the demo deal", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });

  // the demo link is visible on the login page and opens the demo ledger
  const demoLink = page.getByRole("link", { name: /Try the demo deal/ });
  await expect(demoLink).toBeVisible({ timeout: 30_000 });
  await demoLink.click();
  await expect(page).toHaveURL(/\/deal\//, { timeout: 30_000 });
  await expect(page.getByText("Sample data — this demo deal is labelled as sample and needs no login.")).toBeVisible({
    timeout: 30_000,
  });
});
