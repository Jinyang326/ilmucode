"use client";

import { useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabaseBrowser";

/**
 * The magic-link landing: Supabase redirects here with the session tokens in
 * the URL fragment (#access_token=...&refresh_token=...). The fragment never
 * reaches a server route, so this client page reads it, calls setSession and
 * forwards to the app — the same end state as the OAuth callback.
 */
export default function MagicLoginPage() {
  const [status, setStatus] = useState<"working" | "error">("working");
  useEffect(() => {
    const run = async () => {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const access = hash.get("access_token");
      const refresh = hash.get("refresh_token");
      if (!access || !refresh) {
        setStatus("error");
        return;
      }
      const supabase = supabaseBrowser();
      const { error } = await supabase.auth.setSession({ access_token: access, refresh_token: refresh });
      if (error) {
        setStatus("error");
        return;
      }
      window.location.replace("/");
    };
    run();
  }, []);
  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pt-16 text-center">
      {status === "working" ? <p className="text-sm text-neutral-600">Signing you in…</p> : (
        <div>
          <p className="text-sm text-red-700">The link did not work. Go back and use Google sign-in.</p>
          <a href="/login" className="mt-3 inline-block text-sm underline">Back to sign-in</a>
        </div>
      )}
    </main>
  );
}
