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
  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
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

test("e. one home load makes one sync and at most two inbox requests; tab switches add no sync", async ({ page }) => {
  await signIn(page);
  // let signIn's own home load finish before counting
  await page.waitForLoadState("networkidle");
  const counts = { sync: 0, inbox: 0 };
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === "/api/sync" && r.method() === "POST") counts.sync += 1;
    if (path === "/api/inbox" && r.method() === "GET") counts.inbox += 1;
  });
  await page.goto("/");
  await expect(page.getByText("Inbox — nothing waiting").or(page.getByText(/waiting in your inbox/))).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForLoadState("networkidle");
  expect(counts.sync).toBe(1);
  expect(counts.inbox).toBeLessThanOrEqual(2);

  // switching tabs remounts the inbox block, but the visit's sync is shared
  await page.getByRole("navigation").getByRole("button", { name: "Get started" }).click();
  await expect(page.getByText("Instagram", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("navigation").getByRole("button", { name: "Campaigns" }).click();
  await page.waitForLoadState("networkidle");
  expect(counts.sync).toBe(1);
});

test("f. a hash change on an open home page switches the tab", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => {
    window.location.hash = "#apps";
  });
  await expect(page.getByText("Instagram", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    window.location.hash = "#money";
  });
  await expect(page.getByRole("button", { name: /^Received/ })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    window.location.hash = "";
  });
  await expect(page.getByRole("button", { name: "+ Create campaign" })).toBeVisible({ timeout: 30_000 });
});

test("g. Get started links to /import, which has a back link and the language switch", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation").getByRole("button", { name: "Get started" }).click();
  await page.getByRole("link", { name: "No app to connect? Paste a chat or upload a WhatsApp export." }).click();
  await expect(page).toHaveURL(/\/import$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Import a chat" })).toBeVisible();

  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page.getByRole("heading", { name: "导入聊天" })).toBeVisible();
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Import a chat" })).toBeVisible();

  await page.getByRole("link", { name: "Back to campaigns" }).click();
  await expect(page).toHaveURL(/127\.0\.0\.1:3100\/$/, { timeout: 30_000 });
});
