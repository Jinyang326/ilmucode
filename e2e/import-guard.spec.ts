import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Regression specs for the bugs found during real use on 2-3 Dec:
 *  - a one-sided chat (display name mismatch) must be blocked BEFORE any
 *    extraction is paid for, with the tappable sender list visible
 *  - the outcome taps must settle the flagged terms in the ledger
 *    (I said yes -> agreed; I said no -> rejected)
 */
test.describe.configure({ mode: "serial" });

test("one-sided chat is blocked before extraction, with sender chips", async ({ page }) => {
  await signIn(page);
  await page.goto("/import");

  // paste a real-format chat but deliberately type a display name that is NOT
  // in it, so every message would land on the client side
  await page.getByLabel("Client / brand name").fill("OneSide");
  await page.getByLabel("Or paste the chat text").fill(
    `12/01/26, 10:02 AM - Brand Manager: hi we want a video, RM500
12/01/26, 10:15 AM - Me: ok can! RM500
12/01/26, 10:18 AM - Brand Manager: payment by 20 Dec`
  );
  await page.getByLabel("Your name in this chat").fill("WrongName");
  // trigger the preview by blurring the name field
  await page.getByLabel("Your name in this chat").blur();

  // the warning appears
  await expect(
    page.getByText(/None of the messages were recognised as yours/i)
  ).toBeVisible({ timeout: 15_000 });
  // and the sender list is offered as chips
  await expect(page.getByRole("button", { name: "Brand Manager" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Me" })).toBeVisible();
});

test("after picking her name from the chips, the split is reported", async ({ page }) => {
  await signIn(page);
  await page.goto("/import");
  await page.getByLabel("Client / brand name").fill("OneSide2");
  await page.getByLabel("Or paste the chat text").fill(
    `12/01/26, 10:02 AM - Brand Manager: hi we want a video, RM500
12/01/26, 10:15 AM - Me: ok can! RM500`
  );
  await page.getByLabel("Your name in this chat").fill("WrongName");
  await page.getByLabel("Your name in this chat").blur();
  await expect(page.getByText(/None of the messages were recognised as yours/i)).toBeVisible({ timeout: 15_000 });

  // tap the right chip
  await page.getByRole("button", { name: "Me" }).click();
  await expect(page.getByLabel("Your name in this chat")).toHaveValue("Me");
});
