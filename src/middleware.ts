import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Keeps the Supabase session cookie fresh on every request (Next.js 15 uses
 * middleware.ts) and sends a visitor who is not signed in to /login.
 *
 * Stays open without login:
 * - /login itself
 * - /deal/[id], so the demo deal still opens logged-out (a real deal's API
 *   calls still refuse a stranger)
 * - /api/*, because each API route decides what a signed-out caller may do
 *   (webhooks, cron and OAuth callbacks must not be redirected)
 * - /auth/*, where Google / Instagram sign-in comes back with its code
 */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return response;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // refreshes the token when it has expired; do not run code between createServerClient and this call
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  // already signed in: the login page has nothing to do
  if (signedIn && pathname === "/login") {
    return redirectKeepingCookies(request, response, "/");
  }

  if (!signedIn && !isPublicPath(pathname)) {
    const target = `/login?next=${encodeURIComponent(pathname + search)}`;
    return redirectKeepingCookies(request, response, target);
  }
  return response;
}

function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/deal/")
  );
}

/** Redirect while keeping any refreshed session cookies from `response`. */
function redirectKeepingCookies(request: NextRequest, response: NextResponse, to: string) {
  const redirect = NextResponse.redirect(new URL(to, request.url));
  response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
  return redirect;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
