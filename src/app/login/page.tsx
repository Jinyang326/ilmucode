"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { passwordRequirements, passwordMeetsRules } from "@/lib/loginRules";
import { LangToggle, useLang } from "@/lib/i18n";

/**
 * Email + password sign-in and sign-up. Supabase's built-in email only reaches
 * project team members, so "Confirm email" must be off in Supabase Auth for
 * pilot users to sign up here.
 *
 * Sign-up enforces a real password: at least 8 characters with upper case,
 * lower case and a digit or symbol — the account holds her client chats.
 * Forgot password: self-serve email reset needs a domain-bound sender we
 * deliberately did not buy for the hackathon, so the route is "contact us";
 * a team member resets it with the service role key.
 */

const TEAM_EMAIL = "jinyangwong3839@gmail.com";

function InstagramIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="17.2" cy="6.8" r="1.3" fill="currentColor" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
      <path fill="#4285F4" d="M23 12.3c0-.9-.1-1.5-.2-2.2H12v4h6.2c-.1 1-.8 2.6-2.3 3.6l3.6 2.8c2.1-2 3.5-4.9 3.5-8.2z" />
      <path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.8c-1 .7-2.4 1.2-3.7 1.2-2.9 0-5.3-1.9-6.2-4.5l-3.8 2.9C3.9 20.6 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.8 14.2c-.2-.7-.4-1.5-.4-2.2s.1-1.5.4-2.2L2 7c-.9 1.6-1.4 3.3-1.4 5s.5 3.4 1.4 5l3.8-2.8z" />
      <path fill="#EA4335" d="M12 4.8c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.5 1.6 15 0.6 12 0.6 7.7 0.6 3.9 3 2 7l3.8 2.8C6.7 7.2 9.1 4.8 12 4.8z" />
    </svg>
  );
}

/** Where to go after sign-in: the page the middleware sent her from, same-site paths only. */
function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/login")) return "/";
  return raw;
}

export default function LoginPage() {
  const { t } = useLang();
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("auth_error") === "oauth"
      ? "The social sign-in did not complete. Try again, or use email."
      : null
  );
  // the demo deal's id: /api/deals serves it without login (demo only), so
  // the link below can go straight to the ledger
  const [demoId, setDemoId] = useState<string | null>(null);
  // where to go after sign-in: the page the middleware sent her from
  const [next, setNext] = useState("/");
  useEffect(() => {
    setNext(safeNext(new URLSearchParams(window.location.search).get("next")));
    fetch("/api/deals")
      .then((r) => (r.ok ? r.json() : { deals: [] }))
      .then((d: { deals?: { id: string; is_demo: boolean }[] }) => {
        const demo = (d.deals ?? []).find((x) => x.is_demo);
        if (demo) setDemoId(demo.id);
      })
      .catch(() => {});
  }, []);

  async function socialSignIn(provider: "facebook" | "google") {
    setError(null);
    setBusy(true);
    const supabase = supabaseBrowser();
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}` },
    });
    if (error) {
      setError(error.message);
      setBusy(false);
    }
    // success: the browser left for the provider and comes back to /auth/callback
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "signup") {
      if (!passwordMeetsRules(password)) {
        setError("Please meet all the password rules below.");
        return;
      }
    }
    setBusy(true);
    const supabase = supabaseBrowser();
    const { data, error } =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    if (!data.session) {
      // sign-up worked but Supabase still requires email confirmation
      setError("Account created, but email confirmation is still on in Supabase, so you cannot sign in yet.");
      setBusy(false);
      return;
    }
    router.replace(next);
    router.refresh();
  }

  const rules = passwordRequirements(password);
  const showRules = mode === "signup" && password.length > 0;

  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-10">
      <div className="flex items-center justify-between">
        <span className="text-lg font-bold">BriefCheck</span>
        <LangToggle />
      </div>
      <h1 className="mt-2 text-2xl font-bold">{mode === "signin" ? t("Sign in") : t("Create an account")}</h1>
      <p className="mt-1 text-sm text-neutral-700">{t("Your deals are private to your account.")}</p>

      <div className="mt-6 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => socialSignIn("facebook")}
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white p-3 text-sm font-semibold text-neutral-900 disabled:opacity-40"
        >
          <InstagramIcon />
          {t("Continue with Instagram")}
        </button>
        <button
          type="button"
          onClick={() => socialSignIn("google")}
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white p-3 text-sm font-semibold text-neutral-900 disabled:opacity-40"
        >
          <GoogleIcon />
          {t("Continue with Google")}
        </button>
      </div>
      <div className="mt-6 flex items-center gap-3 text-xs text-neutral-400">
        <span className="h-px flex-grow bg-neutral-200" />
        {t("or use email")}
        <span className="h-px flex-grow bg-neutral-200" />
      </div>

      <form onSubmit={submit} className="mt-3 space-y-4">
        <label className="block">
          <span className="text-sm font-medium">{t("Email")}</span>
          <input
            type="email"
            required
            autoComplete="email"
            className="mt-1 w-full rounded-lg border p-3"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium">{t("Password")}</span>
          <input
            type="password"
            required
            minLength={mode === "signup" ? 8 : 1}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            className="mt-1 w-full rounded-lg border p-3"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {showRules && (
          <ul className="space-y-1 rounded-lg border p-3 text-xs">
            {rules.map((r) => (
              <li key={r.label} className={r.ok ? "text-green-700" : "text-neutral-700"}>
                {r.ok ? "✓" : "•"} {t(r.label)}
              </li>
            ))}
          </ul>
        )}

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{t(error)}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-xl bg-neutral-900 p-4 font-semibold text-white disabled:opacity-40"
        >
          {busy ? t("Please wait…") : mode === "signin" ? t("Sign in") : t("Create account")}
        </button>
      </form>

      <button
        onClick={() => {
          setMode(mode === "signin" ? "signup" : "signin");
          setError(null);
        }}
        className="mt-4 w-full text-center text-sm text-neutral-700 underline"
      >
        {mode === "signin" ? t("No account yet? Create one") : t("Already have an account? Sign in")}
      </button>

      {mode === "signin" && (
        <p className="mt-4 text-center text-xs text-neutral-600">
          {t("Forgot your password? Email")}{" "}
          <a href={`mailto:${TEAM_EMAIL}`} className="text-blue-600 underline">
            {TEAM_EMAIL}
          </a>{" "}
          {t("— we'll reset it for you in minutes.")}
        </p>
      )}

      {/* the demo needs no account — judges use it, so it stays reachable here */}
      {demoId && (
        <Link
          href={`/deal/${demoId}`}
          className="mt-8 flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5"
        >
          <span className="flex-grow text-[13px] font-semibold text-blue-900">{t("Try the demo deal")}</span>
          <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
            {t("Sample")}
          </span>
        </Link>
      )}
    </main>
  );
}
