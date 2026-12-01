"use client";

import { createBrowserClient } from "@supabase/ssr";

/** Supabase client for the browser: sign up, sign in, sign out. */
export function supabaseBrowser() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}
