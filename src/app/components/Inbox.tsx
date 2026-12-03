"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/**
 * The home page's social media block: connect buttons, the apps she synced,
 * sync now, and a link to /inbox with how many items are waiting. The
 * yes/no cards and the WeChat notes live on /inbox, not here. It calls
 * POST /api/sync once on load, then shows what /api/inbox returns.
 */

type InboxData = {
  connections: { id: string; provider: string; display_name: string | null; status: string; last_synced_at: string | null }[];
  pending: {
    id: string;
    peer_name: string | null;
    peer_handle: string | null;
    peer_follows: boolean | null;
    follows_peer: boolean | null;
    last_message_at: string | null;
  }[];
  items: { id: string; kind: string | null; preview: string; createdAt: string }[];
  deals: { id: string; client_name: string }[];
};

const WHATSAPP_CONSENT_KEY = "briefcheck.whatsappConsent";

const CONNECT_BUTTON =
  "shrink-0 rounded-full bg-neutral-900 px-3.5 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50";

const APP_STYLE: Record<string, { short: string; bg: string; hint: string }> = {
  instagram: {
    short: "IG",
    bg: "bg-gradient-to-br from-[#f58529] via-[#dd2a7b] to-[#8134af]",
    hint: "DMs from your professional account",
  },
  whatsapp_business: { short: "WA", bg: "bg-[#1f8f4e]", hint: "Chats on your WhatsApp Business number" },
  wechat: { short: "WeChat", bg: "bg-[#07a35a] text-[9px]", hint: "Notes you forward to your ClawBot" },
};

function syncedAgo(iso: string | null): string {
  if (!iso) return "Not synced yet";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "Synced just now";
  if (min < 60) return `Synced ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `Synced ${h} h ago`;
  return `Synced ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

const PROVIDERS = [
  { key: "instagram", label: "Instagram", connect: "/api/connect/instagram/start" },
  { key: "whatsapp_business", label: "WhatsApp Business", connect: null },
  { key: "wechat", label: "WeChat", connect: null },
];

export default function Inbox({ signedIn }: { signedIn: boolean }) {
  const [data, setData] = useState<InboxData | null>(null);
  const [busy, setBusy] = useState(false);
  const [whatsappLink, setWhatsappLink] = useState<string | null>(null);
  const [connectedNote, setConnectedNote] = useState<string | null>(null);
  // WhatsApp asks for her permission once; the answer is kept in this browser
  const [askWhatsApp, setAskWhatsApp] = useState(false);
  const [wechatQr, setWechatQr] = useState<{ img: string; qrcode: string } | null>(null);
  const [wechatStatus, setWechatStatus] = useState<string | null>(null);
  const [wechatVerifyCode, setWechatVerifyCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/inbox");
    if (res.status === 401) return; // signed out: nothing to show
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? "could not load the inbox");
      return;
    }
    setData(await res.json());
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    // connect results come back as query flags on the URL
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect_error") === "instagram") {
      setConnectError("Instagram didn't connect. Try again, or check the account is a professional account in a business portfolio.");
    } else if (params.get("connected") === "whatsapp") {
      setConnectedNote("WhatsApp Business connected. New chats show up in your Inbox.");
    } else if (params.get("connect_failed") === "whatsapp") {
      setConnectError("WhatsApp Business didn't connect. Try again.");
    }
    // show the inbox at once; sync in the background and refresh after
    load();
    fetch("/api/sync", { method: "POST" })
      .then(async (res) => {
        const message = await syncErrorMessage(res);
        if (message) setError(message);
      })
      .catch(() => {})
      .finally(() => load());
  }, [signedIn, load]);

  async function syncNow() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const message = await syncErrorMessage(res);
      if (message) setError(message);
      await load();
    } finally {
      setBusy(false);
    }
  }

  /** WhatsApp: ask once (kept in this browser), then go to the setup link. */
  function startWhatsApp() {
    let allowed = false;
    try {
      allowed = window.localStorage.getItem(WHATSAPP_CONSENT_KEY) === "yes";
    } catch {
      // storage unavailable: ask every time rather than assume consent
    }
    if (allowed) connectWhatsApp();
    else setAskWhatsApp(true);
  }

  function allowWhatsApp() {
    try {
      window.localStorage.setItem(WHATSAPP_CONSENT_KEY, "yes");
    } catch {
      // the answer still holds for this connect
    }
    setAskWhatsApp(false);
    connectWhatsApp();
  }

  async function connectWhatsApp() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/connect/whatsapp-business", { method: "POST" });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not start the WhatsApp setup");
        return;
      }
      const r = (await res.json()) as { linkUrl?: string; connected?: boolean };
      if (r.connected) {
        // a number already connected in Kapso was picked up right away
        setConnectedNote("WhatsApp Business connected. New chats show up in your Inbox.");
        await load();
        return;
      }
      if (r.linkUrl) {
        setWhatsappLink(r.linkUrl);
        // same tab: the setup link's success redirect brings her back here
        window.location.href = r.linkUrl;
      }
    } finally {
      setBusy(false);
    }
  }

  async function connectWeChat() {
    setError(null);
    setWechatStatus(null);
    setWechatVerifyCode(null);
    setBusy(true);
    try {
      const res = await fetch("/api/connect/wechat", { method: "POST" });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not get a WeChat QR code");
        return;
      }
      const r = (await res.json()) as { qrcode: string; qrcodeImgContent: string };
      setWechatQr({ img: r.qrcodeImgContent, qrcode: r.qrcode });
      // poll the QR status until confirmed, expired or blocked
      pollWeChatStatus(r.qrcode);
    } finally {
      setBusy(false);
    }
  }

  async function pollWeChatStatus(qrcode: string, host?: string) {
    for (;;) {
      await new Promise((r) => setTimeout(r, 3_000));
      let r:
        | { status?: string; connectionStored?: boolean; redirectHost?: string }
        | null = null;
      try {
        const params = new URLSearchParams({ qrcode });
        if (host) params.set("host", host);
        if (wechatVerifyCode) params.set("verify_code", wechatVerifyCode);
        const res = await fetch(`/api/connect/wechat/status?${params.toString()}`);
        if (res.ok) r = await res.json();
      } catch {
        // a poll failed; keep trying
      }
      if (r?.status === "confirmed") {
        setWechatStatus("WeChat connected. Messages you send to your ClawBot will show up in your notes.");
        setWechatQr(null);
        setWechatVerifyCode(null);
        await load();
        return;
      }
      if (r?.status === "scaned_but_redirect" && r.redirectHost) {
        // the poll must continue against the redirected host
        host = r.redirectHost;
        setWechatStatus("Scanned — finishing the login…");
        continue;
      }
      if (r?.status === "expired") {
        setWechatStatus("The QR code expired. Try again.");
        setWechatQr(null);
        return;
      }
      if (r?.status === "need_verifycode") {
        setWechatStatus("WeChat wants a verification code.");
        return; // she types the code; the Submit button resumes the poll
      }
      if (r?.status === "verify_code_blocked") {
        setWechatStatus("Too many wrong codes, try again later.");
        setWechatQr(null);
        return;
      }
      if (r?.status === "binded_redirect") {
        setWechatStatus("This WeChat is already connected.");
        setWechatQr(null);
        return;
      }
      if (r?.status) setWechatStatus(r.status === "scaned" ? "Scanned — confirm on your phone." : "Waiting for the scan…");
    }
  }

  if (!signedIn || data === null) return null;

  const needsReconnect = data.connections.find((c) => c.status === "error");
  const waiting = data.pending.length + data.items.length;

  return (
    <section className="mt-5">
      <div className="flex items-center justify-between">
        <h2 className="text-[11px] font-bold uppercase tracking-wide text-neutral-700">Your social media</h2>
        {data.connections.length > 0 && (
          <button
            onClick={syncNow}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-full border border-neutral-300 bg-white px-3 py-1 text-[12px] font-semibold text-neutral-900 disabled:opacity-60"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              className={busy ? "animate-spin" : ""}
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5" />
            </svg>
            {busy ? "Syncing…" : "Sync now"}
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {connectError && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm">{connectError}</p>}
      {needsReconnect && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm">
          {needsReconnect.provider === "instagram" ? "Reconnect Instagram" : "Reconnect a connection"} — its access expired.
        </p>
      )}

      {whatsappLink && (
        <p className="mt-2 rounded-lg border p-2 text-sm">Opening the WhatsApp Business setup link…</p>
      )}
      {wechatQr && (
        <div className="mt-2 rounded-lg border p-3 text-sm">
          <p>Scan this in WeChat to connect your ClawBot:</p>
          {/* a base64 data URL the QR endpoint returns; next/image cannot optimize it */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`data:image/png;base64,${wechatQr.img}`} alt="WeChat login QR code" className="mt-2 h-48 w-48" />
        </div>
      )}
      {wechatStatus?.includes("verification code") && wechatQr && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (wechatVerifyCode) pollWeChatStatus(wechatQr.qrcode);
          }}
        >
          <input
            inputMode="numeric"
            pattern="\d*"
            value={wechatVerifyCode ?? ""}
            onChange={(e) => setWechatVerifyCode(e.target.value)}
            placeholder="Enter the number shown in WeChat"
            className="rounded-lg border px-2 py-1 text-sm"
            aria-label="Enter the number shown in WeChat"
          />
          <button type="submit" className="rounded-lg border px-3 py-1.5 text-sm">
            Submit
          </button>
        </form>
      )}
      {wechatStatus && <p className="mt-2 text-sm text-neutral-600">{wechatStatus}</p>}
      {connectedNote && <p className="mt-2 text-sm text-green-700">{connectedNote}</p>}

      <ul className="mt-2 divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {PROVIDERS.map((p) => {
          const conn = data.connections.find((c) => c.provider === p.key);
          const style = APP_STYLE[p.key];
          const broken = conn?.status === "error";
          const connectButton = (label: string) =>
            p.key === "instagram" ? (
              <a href={p.connect ?? "#"} className={CONNECT_BUTTON}>
                {label}
              </a>
            ) : (
              <button
                onClick={() => (p.key === "whatsapp_business" ? startWhatsApp() : connectWeChat())}
                disabled={busy}
                className={CONNECT_BUTTON}
              >
                {label}
              </button>
            );
          return (
            <li key={p.key} className="px-3 py-2.5">
              <div className="flex items-center gap-2.5">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold text-white ${style.bg}`}
                  aria-hidden="true"
                >
                  {style.short}
                </span>
                <span className="min-w-0 flex-grow">
                  <span className="block text-[14px] font-semibold text-neutral-900">{p.label}</span>
                  <span className={`block truncate text-[12px] ${broken ? "text-amber-800" : "text-neutral-700"}`}>
                    {!conn
                      ? style.hint
                      : broken
                        ? "Access expired — reconnect"
                        : `${conn.display_name ? `${conn.display_name} · ` : ""}${syncedAgo(conn.last_synced_at)}`}
                  </span>
                </span>
                {!conn ? (
                  connectButton("Connect")
                ) : broken ? (
                  connectButton("Reconnect")
                ) : (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-green-100 px-2.5 py-1 text-[12px] font-semibold text-green-800">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                      <path d="M5 12l5 5L20 7" />
                    </svg>
                    Connected
                  </span>
                )}
              </div>

              {p.key === "whatsapp_business" && askWhatsApp && (
                <div className="mt-2.5 rounded-lg border border-neutral-300 bg-[#FBFAF8] px-3 py-2.5">
                  <p className="text-[13px] font-semibold text-neutral-900">Allow BriefCheck to read your WhatsApp Business chats?</p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] leading-snug text-neutral-800">
                    <li>New chats show up in your Inbox first. Nothing is read until you say yes to that chat.</li>
                    <li>Names and phone numbers are masked before the AI reads anything.</li>
                    <li>BriefCheck never sends a message for you.</li>
                  </ul>
                  <p className="mt-1.5 text-[11px] text-neutral-700">You only need to answer this once.</p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      onClick={allowWhatsApp}
                      disabled={busy}
                      className="flex-grow rounded-lg bg-neutral-900 px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                    >
                      Allow and continue
                    </button>
                    <button
                      onClick={() => setAskWhatsApp(false)}
                      className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[13px] font-semibold text-neutral-800"
                    >
                      Not now
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <Link
        href="/inbox"
        className="mt-3 flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5"
      >
        <span className="flex-grow text-[13px] font-semibold">
          {waiting > 0 ? `${waiting} waiting in your inbox` : "Inbox — nothing waiting"}
        </span>
        {waiting > 0 && (
          <span className="rounded-full bg-amber-700 px-2 py-0.5 text-[11px] font-bold text-white">{waiting}</span>
        )}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#525252" strokeWidth="2" aria-hidden="true">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </Link>
    </section>
  );
}

/**
 * /api/sync answers 200 even when a channel failed: each failure sits in
 * results[].error. Turn those (or a non-200) into one line for the inbox.
 */
async function syncErrorMessage(res: Response): Promise<string | null> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    results?: { provider: string; ok: boolean; error?: string }[];
  };
  if (!res.ok) return body.error ?? "sync failed";
  const failed = (body.results ?? []).filter((r) => !r.ok);
  if (failed.length === 0) return null;
  return failed.map((r) => `${r.provider} sync failed: ${r.error ?? "unknown error"}`).join(" · ");
}
