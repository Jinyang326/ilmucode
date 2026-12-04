"use client";

import { useState } from "react";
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

export default function LoginPage() {
  const { t } = useLang();
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    router.push("/");
    router.refresh();
  }

  const rules = passwordRequirements(password);
  const showRules = mode === "signup" && password.length > 0;

  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-10">
      <div className="flex items-center justify-between">
        <Link href="/" className="text-sm text-neutral-600">{t("← Back")}</Link>
        <LangToggle />
      </div>
      <h1 className="mt-2 text-2xl font-bold">{mode === "signin" ? t("Sign in") : t("Create an account")}</h1>
      <p className="mt-1 text-sm text-neutral-700">{t("Your deals are private to your account.")}</p>

      <form onSubmit={submit} className="mt-6 space-y-4">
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
    </main>
  );
}
