import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { signIn } from "./helpers";

/**
 * Xiaohongshu screenshot import (signed in): choose Xiaohongshu on the import
 * page, upload the PNG fixture, press Read screenshots — ILMU is mocked, so
 * the chat box fills with the mock's transcript.
 */
test("Xiaohongshu screenshot import fills the chat box with the mock transcript", async ({ page }) => {
  await signIn(page);

  await page.goto("/import");
  await page.getByLabel("Where is this chat from?").selectOption("xiaohongshu");
  await page
    .getByLabel("Upload the chat screenshots")
    .setInputFiles(resolve(process.cwd(), "e2e/fixtures/chat.png"));
  await page.getByRole("button", { name: /^Read screenshots/ }).click();

  const chatBox = page.getByLabel("Or paste the chat text");
  await expect(chatBox).toHaveValue(/Client: Hi! Can you do 1 XHS video for RM500\?/, { timeout: 30_000 });
  await expect(chatBox).toHaveValue(/Me: Ok can! Post by 5 Dec ya/);
  await expect(chatBox).toHaveValue(/Client: 可以加一个抖音视频吗？/);
});
