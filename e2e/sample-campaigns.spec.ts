import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Get started: the invited-accounts notice, and Add sample campaigns, which
 * loads the 3 labelled samples once through the normal import (ILMU mocked).
 * The samples are deleted at the end so later specs see only their own data.
 */
test.describe.configure({ mode: "serial" });

const SAMPLES = ["Lumi Glow (sample)", "Kopi Kaw Raya (sample)", "Teh Tarik Co (sample)"];
const esc = (s: string) => s.replace(/[()]/g, "\\$&");

test("a. Get started shows the notice and adds the 3 sample campaigns once", async ({ page }) => {
  await signIn(page);
  await page.goto("/#apps");
  await expect(page.getByText(/Right now, Instagram and WhatsApp Business connect only for invited accounts/)).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Add sample campaigns" }).click();
  await expect(page.getByText("3 sample campaigns added. Open them from the Campaigns tab.")).toBeVisible({ timeout: 90_000 });
  // once they are in, the button gives way to a note
  await expect(page.getByText("The sample campaigns are in your account.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Add sample campaigns" })).toHaveCount(0);

  await page.getByRole("button", { name: "Campaigns", exact: true }).click();
  for (const n of SAMPLES) {
    await expect(page.getByRole("link", { name: new RegExp(esc(n)) })).toBeVisible({ timeout: 30_000 });
  }

  // clean up through the app's own delete route
  const res = await page.request.get("/api/deals");
  const { deals } = (await res.json()) as { deals: { id: string; client_name: string; is_demo: boolean }[] };
  const mine = deals.filter((d) => !d.is_demo && SAMPLES.includes(d.client_name));
  expect(mine).toHaveLength(3);
  for (const d of mine) {
    const del = await page.request.delete(`/api/deals/${d.id}/delete`);
    expect(del.ok()).toBe(true);
  }
});

test("b. the sign-in page says Instagram sign-in is invite-only and points to Google", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("Instagram sign-in works only for invited accounts for now. Use Google to try BriefCheck.")).toBeVisible();
});
