import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

/**
 * GET /auth/callback — the redirect target for social sign-in (Instagram,
 * Google) through Supabase. Supabase redirects here with a code; we exchange
 * it for the session cookie server-side, then land on the page she was
 * sent to sign in from (?next=, same-site paths only) or the home page. An
 * error goes back to the login page with a flag.
 */
export async function GET(req: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");
  const rawNext = searchParams.get("next");
  const next = rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//") && !rawNext.startsWith("/login") ? rawNext : "/";
  if (!url || !anonKey) {
    return NextResponse.redirect(`${origin}/login?auth_error=not_configured`);
  }
  // magic links redirect with the tokens in the URL fragment (#access_token=...),
  // which never reaches the server; a code param means a real OAuth flow
  if (code) {
    const store = await cookies();
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (list) => {
          try {
            list.forEach((c) => store.set(c.name, c.value, c.options));
          } catch {
            // response already streaming: the middleware picks the cookies up
          }
        },
      },
    });
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }
  return NextResponse.redirect(`${origin}/login?auth_error=oauth`);
}
