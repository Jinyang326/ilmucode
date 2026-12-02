import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { verifyOAuthState } from "@/lib/oauthState";
import { seal } from "@/lib/secretBox";
import { INSTAGRAM_API_URL } from "@/lib/providers/instagram";

/**
 * GET /api/connect/instagram/callback — the OAuth return point.
 * Checks the state (HMAC of the signed-in user, 10-minute expiry), exchanges
 * the code with the Meta app id/secret for a Business Integration System User
 * token, then stores one connections row per shared Instagram account (token
 * sealed, never in the browser). Redirects to /?connected=instagram.
 */
export async function GET(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect Instagram." }, { status: 401 });
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state) {
    return NextResponse.json({ error: "code and state are required" }, { status: 400 });
  }

  try {
    // the state must be valid AND issued for this user
    const stateUser = verifyOAuthState(state);
    if (stateUser !== userId) {
      return NextResponse.json({ error: "state does not match this user" }, { status: 400 });
    }

    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    const baseUrl = process.env.APP_BASE_URL;
    if (!appId || !appSecret || !baseUrl) {
      return NextResponse.json({ error: "Instagram connect is not configured" }, { status: 500 });
    }

    // exchange the code for the system-user access token
    const tokenUrl = new URL(`${INSTAGRAM_API_URL}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", `${baseUrl}/api/connect/instagram/callback`);
    tokenUrl.searchParams.set("code", code);
    const tokenRes = await fetch(tokenUrl, { signal: AbortSignal.timeout(20_000) });
    const tokenData = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
    if (!tokenRes.ok || !tokenData?.access_token) {
      throw new Error(`token exchange failed: HTTP ${tokenRes.status}`);
    }

    // the Instagram accounts the client shared
    const accountsRes = await fetch(
      `${INSTAGRAM_API_URL}/me/assigned_instagram_accounts?fields=id,username&access_token=${encodeURIComponent(tokenData.access_token)}`,
      { signal: AbortSignal.timeout(20_000) }
    );
    const accounts = (await accountsRes.json().catch(() => null)) as
      | { data?: { id: string; username?: string }[] }
      | null;
    if (!accountsRes.ok || !accounts?.data?.length) {
      throw new Error(`no shared Instagram accounts: HTTP ${accountsRes.status}`);
    }

    const db = supabaseAdmin();
    for (const account of accounts.data) {
      const { error } = await db.from("connections").upsert(
        {
          user_id: userId,
          provider: "instagram",
          external_account_id: account.id,
          display_name: account.username ?? null,
          token_encrypted: seal(tokenData.access_token),
          status: "active",
        },
        { onConflict: "provider,external_account_id" }
      );
      if (error) throw new Error(error.message);
    }

    return NextResponse.redirect(`${baseUrl}/?connected=instagram`);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
