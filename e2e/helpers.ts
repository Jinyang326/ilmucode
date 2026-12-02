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
 * extraction), "reply" (draft reply), "image" (screenshot reading). Also
 * returns graphRequests: the Instagram Graph API calls the app made, with the
 * path and the fields each asked for, so a spec can prove message text was
 * never requested for a pending conversation.
 */
export async function mockCalls(): Promise<{
  counts: Record<string, number>;
  graphRequests: { path: string; fields: string }[];
}> {
  const res = await fetch("http://127.0.0.1:4010/__calls");
  if (!res.ok) throw new Error(`could not read the ILMU mock's call log: HTTP ${res.status}`);
  return (await res.json()) as { counts: Record<string, number>; graphRequests: { path: string; fields: string }[] };
}
