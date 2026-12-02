import { NextResponse } from "next/server";
import { currentUserId } from "@/lib/supabase";
import { createOAuthState } from "@/lib/oauthState";

/**
 * GET /api/connect/instagram/start — signed-in creators only.
 * Redirects to the Instagram Login URL copied from the Meta App Dashboard
 * (it already holds the client id, configuration id and redirect URL), with
 * our state appended: an HMAC of the user id plus a 10-minute expiry.
 */
export async function GET() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect Instagram." }, { status: 401 });
  }

  const loginUrl = process.env.INSTAGRAM_LOGIN_URL;
  if (!loginUrl) {
    return NextResponse.json({ error: "Instagram login is not configured" }, { status: 500 });
  }

  const state = createOAuthState(userId);
  const url = new URL(loginUrl);
  url.searchParams.set("state", state);
  return NextResponse.redirect(url.toString());
}
