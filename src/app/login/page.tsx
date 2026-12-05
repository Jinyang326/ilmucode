"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { LangToggle, useLang } from "@/lib/i18n";

/**
 * Social-only sign-in: Google and Instagram (the Instagram identity comes
 * through Meta's Facebook Login for Business provider). Email sign-up and
 * password reset were removed: the pilot users are creators who live on
 * these two platforms, and the account holds nothing without a connected
 * chat anyway. Supabase's email sender only reaches team members, so it was
 * never a real signup path for them.
 */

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("auth_error") === "oauth"
      ? "The sign-in did not complete. Try again."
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

  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-10">
      <div className="flex items-center justify-between">
        <span className="text-lg font-bold">BriefCheck</span>
        <LangToggle />
      </div>
      <h1 className="mt-2 text-2xl font-bold">{t("Sign in")}</h1>
      <p className="mt-1 text-sm text-neutral-700">{t("Your deals are private to your account.")}</p>

      <div className="mt-6 space-y-3">
        <button
          type="button"
          onClick={() => socialSignIn("google")}
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white p-4 text-sm font-semibold text-neutral-900 disabled:opacity-40"
        >
          <GoogleIcon />
          {t("Continue with Google")}
        </button>
        <button
          type="button"
          onClick={() => socialSignIn("facebook")}
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white p-4 text-sm font-semibold text-neutral-900 disabled:opacity-40"
        >
          <InstagramIcon />
          {t("Continue with Instagram")}
        </button>
      </div>

      {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{t(error)}</p>}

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
