import { expect, type Page } from "@playwright/test";

/**
 * Sign in through the real /login page with the throwaway account created in
 * global setup. Credentials come from process.env only (they are never written
 * to disk or logged).
 */
export async function signIn(page: Page) {
  const email = process.env.E2E_USER_EMAIL;
  const password = process.env.E2E_USER_PASSWORD;
  if (!email || !password) {
    throw new Error("E2E_USER_EMAIL / E2E_USER_PASSWORD are not set; did global setup run?");
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "BriefCheck" })).toBeVisible();
}

/**
 * The ILMU mock's request log by kind (GET /__calls). Kinds: "extract" (term
 * extraction), "reply" (draft reply), "image" (screenshot reading).
 */
export async function mockCalls(): Promise<Record<string, number>> {
  const res = await fetch("http://127.0.0.1:4010/__calls");
  if (!res.ok) throw new Error(`could not read the ILMU mock's call log: HTTP ${res.status}`);
  return (await res.json()) as Record<string, number>;
}
