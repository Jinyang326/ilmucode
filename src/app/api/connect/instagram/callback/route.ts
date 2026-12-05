import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { verifyOAuthState } from "@/lib/oauthState";
import { seal } from "@/lib/secretBox";
import { ownedByAnotherUser } from "@/lib/connectionOwner";
import { INSTAGRAM_API_URL } from "@/lib/providers/instagram";

/**
 * GET /api/connect/instagram/callback — the OAuth return point.
 * Checks the state (HMAC of the signed-in user, 10-minute expiry), exchanges
 * the code with the Meta app id/secret for a Business Integration System User
 * token, then stores one connections row per shared Instagram account (token
 * sealed, never in the browser). An account another user already linked —
 * whatever that row's status — is skipped, never taken over: a connection
 * row must never change owner. Redirects to /?connected=instagram (with
 * &skipped=<n> when some accounts were skipped, /?connect_error=instagram_taken
 * when ALL were) or /?connect_error=instagram on any failure (a JSON page
 * after a login redirect is a dead end). The real error is logged
 * server-side only — never account ids or tokens.
 */
export async function GET(req: NextRequest) {
  const fail = (log: string) => {
    // server-side only; no Meta error text, token or code goes anywhere else
    console.error(`instagram connect: ${log}`);
    return NextResponse.redirect(`${process.env.APP_BASE_URL ?? ""}/?connect_error=instagram`);
  };

  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect Instagram." }, { status: 401 });
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state) {
    // she cancelled at Meta: the redirect arrives with error params instead
    return fail(req.nextUrl.searchParams.has("error") ? "user cancelled at Meta" : "code and state are required");
  }

  try {
    // the state must be valid AND issued for this user
    const stateUser = verifyOAuthState(state);
    if (stateUser !== userId) {
      return fail("state does not match this user");
    }

    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    const baseUrl = process.env.APP_BASE_URL;
    if (!appId || !appSecret || !baseUrl) {
      return fail("Instagram connect is not configured");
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
      return fail(`token exchange failed: HTTP ${tokenRes.status}`);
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
      return fail(`no shared Instagram accounts: HTTP ${accountsRes.status}`);
    }

    const db = supabaseAdmin();
    let skipped = 0;
    for (const account of accounts.data) {
      // an account another user already linked is never taken over — not
      // even when that row is revoked (its owner's chats stay its owner's)
      if (await ownedByAnotherUser(db, "instagram", account.id, userId)) {
        skipped += 1;
        continue;
      }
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

    // counts only in the log, never account ids
    if (skipped > 0) console.error(`instagram connect: skipped ${skipped} account(s) already linked elsewhere`);
    if (skipped === accounts.data.length) {
      return NextResponse.redirect(`${baseUrl}/?connect_error=instagram_taken`);
    }
    if (skipped > 0) {
      return NextResponse.redirect(`${baseUrl}/?connected=instagram&skipped=${skipped}`);
    }
    return NextResponse.redirect(`${baseUrl}/?connected=instagram`);
  } catch (e) {
    return fail((e as Error).message);
  }
}
