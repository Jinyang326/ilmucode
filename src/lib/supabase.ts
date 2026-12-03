import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";

/** Supabase client for route handlers, signed in as the visitor (reads their session cookie). */
export async function supabaseRouteClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase env vars are not set");
  const store = await cookies();
  return createServerClient(url, anonKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach((c) => store.set(c.name, c.value, c.options));
        } catch {
          // called where cookies are read-only; the middleware refreshes the session instead
        }
      },
    },
  });
}

/**
 * The signed-in user's id, or null for a visitor who is not signed in.
 * getClaims() verifies the session token, so the id can be trusted for access checks.
 */
export async function currentUserId(): Promise<string | null> {
  try {
    const supabase = await supabaseRouteClient();
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data?.claims?.sub) return null;
    return data.claims.sub;
  } catch {
    return null;
  }
}

/**
 * The signed-in user's verified claims (id and email), or null for a visitor
 * who is not signed in. The email comes from the verified session token, so
 * it can be trusted for TEAM_EMAILS checks.
 */
export async function currentUserClaims(): Promise<{ id: string; email: string | null } | null> {
  try {
    const supabase = await supabaseRouteClient();
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data?.claims?.sub) return null;
    return { id: data.claims.sub, email: (data.claims.email as string | undefined) ?? null };
  } catch {
    return null;
  }
}

/**
 * Admin client (service role) for server-side reads and writes. It bypasses
 * row-level security, so every route must check access with lib/dealAccess first.
 */
export function supabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase service env vars are not set");
  return createClient(url, key, { auth: { persistSession: false } });
}
