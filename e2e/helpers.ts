import { expect, type Page } from "@playwright/test";

/**
 * Sign in with the throwaway account created in global setup. The login page
 * is social-only now, so the UI form is gone; the session is established by
 * calling Supabase auth directly and adding its cookies to the browser — the
 * same state the /auth/callback route would produce after a real OAuth round
 * trip. Credentials come from process.env only (never written to disk).
 */
export async function signIn(page: Page) {
  const email = process.env.E2E_USER_EMAIL;
  const password = process.env.E2E_USER_PASSWORD;
  if (!email || !password) {
    throw new Error("E2E_USER_EMAIL / E2E_USER_PASSWORD are not set; did global setup run?");
  }
  const { createClient } = await import("@supabase/supabase-js");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const supabase = createClient(url, anonKey);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    throw new Error(`e2e sign-in failed: ${error?.message ?? "no session"}`);
  }
  // the cookie the @supabase/ssr middleware reads: sb-<ref>-auth-token,
  // URL-encoded JSON, chunked when long. Add every chunk via the API context.
  const ref = url.match(/https:\/\/(.*?)\.supabase/)?.[1] ?? "";
  const cookieName = `sb-${ref}-auth-token`;
  const payload = encodeURIComponent(
    JSON.stringify({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      token_type: "bearer",
      expires_in: data.session.expires_in,
      expires_at: data.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
    })
  );
  await page.context().addCookies([
    { name: cookieName, value: payload, url: "http://127.0.0.1:3100" },
  ]);
  // the throwaway user is a new account, so the tour would open over every
  // page; specs that test the tour clear this themselves
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("bc:tutorialSeen", "all");
    } catch {
      /* ignore */
    }
  });
  await page.goto("/");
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
