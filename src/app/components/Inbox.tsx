"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import BrandLogo from "./BrandLogo";
import {
  needsReconnect as connectionNeedsReconnect,
  connectionCardState,
  connectedCount,
  identityLine,
} from "@/lib/connectionStatus";
import { useLang } from "@/lib/i18n";
import { shortSender } from "@/lib/wechatGroups";

/**
 * The home page's social media block, in two shapes: the Apps tab view holds
 * the connect buttons, the apps she synced and sync now; the Campaigns view
 * keeps only the inbox bar (channel chips and how many items are waiting).
 * The yes/no cards and the WeChat notes live on /inbox, not here. It calls
 * POST /api/sync once on load, then shows what /api/inbox returns.
 */

type InboxData = {
  connections: { id: string; provider: string; display_name: string | null; status: string; last_synced_at: string | null; external_account_id: string | null }[];
  /** latest conversation activity per connection id (webhook channels have no last_synced_at) */
  lastActivity?: Record<string, string | null>;
  pending: {
    id: string;
    peer_name: string | null;
    peer_handle: string | null;
    peer_follows: boolean | null;
    follows_peer: boolean | null;
    last_message_at: string | null;
    provider: string | null;
  }[];
  items: { id: string; kind: string | null; preview: string; createdAt: string }[];
  deals: { id: string; client_name: string }[];
};

const WHATSAPP_CONSENT_KEY = "briefcheck.whatsappConsent";

const CONNECT_BUTTON =
  "shrink-0 rounded-full bg-neutral-900 px-3.5 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50";

const APP_STYLE: Record<string, { hint: string }> = {
  instagram: { hint: "DMs from your professional account" },
  whatsapp_business: { hint: "Chats on your WhatsApp Business number" },
  wechat: { hint: "Notes you forward to your ClawBot" },
};

/** Badge identity per channel: IG shows the username (display_name), WA shows
 *  the connected phone number (external_account_id). display_name wins if set. */
function badgeIdentity(conn: { provider: string; display_name: string | null; external_account_id: string | null }): string {
  if (conn.display_name) return conn.display_name;
  if (conn.provider === "whatsapp_business" && conn.external_account_id) {
    // stored raw like "6012345678" or "+60 12-345 6789"; show a readable phone form
    const digits = conn.external_account_id.replace(/[^\d+]/g, "");
    return digits.startsWith("+") ? digits : digits ? `+${digits}` : conn.external_account_id;
  }
  return "";
}

/** "· last message 3 min ago" for webhook channels; empty when nothing yet */
function activityAgo(iso: string | null | undefined, t: (en: string, vars?: Record<string, string | number>) => string): string {  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return ` · ${t("last message just now")}`;
  if (min < 60) return ` · ${t("last message {n} min ago", { n: min })}`;
  const h = Math.round(min / 60);
  if (h < 24) return ` · ${t("last message {n} h ago", { n: h })}`;
  return ` · ${t("last message {date}", { date: new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) })}`;
}

/** Channel chips on the home inbox bar: shown only when that channel has
 *  waiting cards, and each links to that channel's view of /inbox. */
const CHANNEL_BADGES = [
  { key: "instagram", label: "IG", className: "bg-[#7b3ff2]" },
  { key: "whatsapp_business", label: "WA", className: "bg-[#22c55e]" },
  { key: "wechat", label: "微信", className: "bg-[#07c160]" },
] as const;

function syncedAgo(iso: string | null, t: (en: string, vars?: Record<string, string | number>) => string): string {
  if (!iso) return t("Not synced yet");
  // (whatsapp_business never polls: see the realtime label in the connection card)
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return t("Synced just now");
  if (min < 60) return t("Synced {n} min ago", { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t("Synced {n} h ago", { n: h });
  return t("Synced {date}", { date: new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) });
}

const PROVIDERS = [
  { key: "instagram", label: "Instagram", connect: "/api/connect/instagram/start" },
  { key: "whatsapp_business", label: "WhatsApp Business", connect: null },
  { key: "wechat", label: "WeChat", connect: null },
];

export default function Inbox({
  signedIn,
  view = "campaigns",
  onConnections,
}: {
  signedIn: boolean;
  view?: "campaigns" | "apps";
  /** reports how many apps are connected, each time /api/inbox loads */
  onConnections?: (n: number) => void;
}) {
  const { t } = useLang();
  const [data, setData] = useState<InboxData | null>(null);
  const [busy, setBusy] = useState(false);
  const [whatsappLink, setWhatsappLink] = useState<string | null>(null);
  const [connectedNote, setConnectedNote] = useState<string | null>(null);
  // WhatsApp asks for her permission once; the answer is kept in this browser
  const [askWhatsApp, setAskWhatsApp] = useState(false);
  const [wechatQr, setWechatQr] = useState<{ img: string; url: string; qrcode: string } | null>(null);
  // the status poll belongs to one QR: a new connect (or unmount) bumps the id and the old loop stops
  const wechatPollRun = useRef(0);
  // "Add another account": the WeChat scan keeps her other WeChat connections
  const wechatAdd = useRef(false);
  const [wechatStatus, setWechatStatus] = useState<string | null>(null);
  const [wechatVerifyCode, setWechatVerifyCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  // the provider whose card is asking "Disconnect <App>?" (inline confirm)
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  // "<App> disconnected." after a successful disconnect
  const [disconnectedNote, setDisconnectedNote] = useState<string | null>(null);
  // "Instagram connected. {n} account(s) skipped: …" — the template and the
  // count live apart, so t() can fill {n} per language
  const [skippedNote, setSkippedNote] = useState<string | null>(null);
  const [skippedCount, setSkippedCount] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch("/api/inbox");
    if (res.status === 401) return; // signed out: nothing to show
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? "could not load the inbox");
      return;
    }
    const body = (await res.json()) as InboxData;
    setData(body);
    // revoked rows (her disconnects) do not count as connected
    onConnections?.(connectedCount(body.connections));
  }, [onConnections]);

  useEffect(() => {
    if (!signedIn) return;
    // connect results come back as query flags on the URL
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect_error") === "instagram") {
      setConnectError("Instagram didn't connect. Try again, or check the account is a professional account in a business portfolio.");
    } else if (params.get("connect_error") === "instagram_taken") {
      // every shared account already belongs to another BriefCheck account
      setConnectError("This Instagram account is already linked to another BriefCheck account.");
    } else if (params.get("connected") === "instagram" && params.get("skipped")) {
      const n = Number(params.get("skipped"));
      // the template goes through t() so zh finds its key; {n} is a var
      setSkippedNote(
        Number.isFinite(n) && n > 0 ? "Instagram connected. {n} account(s) skipped: already linked to another BriefCheck account." : null
      );
      setSkippedCount(n);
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

  useEffect(() => {
    // the status poll must die with the component
    return () => {
      wechatPollRun.current += 1;
    };
  }, []);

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

  /** Disconnect an app (every account of it), or one account with its
   *  connection id: its rows are revoked; campaigns and notes stay. */
  async function disconnect(provider: string, connectionId?: string) {
    setBusy(true);
    setDisconnectError(null);
    try {
      const res = await fetch("/api/connect/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(connectionId ? { provider, connectionId } : { provider }),
      });
      if (!res.ok) {
        setDisconnectError(
          ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not disconnect"
        );
        return;
      }
      setConfirmDisconnect(null);
      setDisconnectedNote(provider);
      await load();
    } finally {
      setBusy(false);
    }
  }

  /** WhatsApp: ask once (kept in this browser), then go to the setup link.
   *  add = "Add another number": always a fresh setup link. */
  const whatsappAdd = useRef(false);
  function startWhatsApp(add = false) {
    whatsappAdd.current = add;
    let allowed = false;
    try {
      allowed = window.localStorage.getItem(WHATSAPP_CONSENT_KEY) === "yes";
    } catch {
      // storage unavailable: ask every time rather than assume consent
    }
    if (allowed) connectWhatsApp(add);
    else setAskWhatsApp(true);
  }

  function allowWhatsApp() {
    try {
      window.localStorage.setItem(WHATSAPP_CONSENT_KEY, "yes");
    } catch {
      // the answer still holds for this connect
    }
    setAskWhatsApp(false);
    connectWhatsApp(whatsappAdd.current);
  }

  async function connectWhatsApp(add = false) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        "/api/connect/whatsapp-business",
        add
          ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: true }) }
          : { method: "POST" }
      );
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

  async function connectWeChat(add = false) {
    wechatAdd.current = add;
    setError(null);
    setWechatStatus(null);
    setWechatVerifyCode(null);
    setBusy(true);
    // a fresh connect stops the previous QR's status poll
    const runId = ++wechatPollRun.current;
    try {
      const res = await fetch("/api/connect/wechat", { method: "POST" });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not get a WeChat QR code");
        return;
      }
      const r = (await res.json()) as { qrcode: string; qrImage: string; qrUrl: string };
      setWechatQr({ img: r.qrImage, url: r.qrUrl, qrcode: r.qrcode });
      // poll the QR status until confirmed, expired or blocked
      pollWeChatStatus(runId, r.qrcode);
    } finally {
      setBusy(false);
    }
  }

  async function pollWeChatStatus(runId: number, qrcode: string, host?: string) {
    for (;;) {
      if (runId !== wechatPollRun.current) return; // a newer connect (or unmount) took over
      await new Promise((r) => setTimeout(r, 3_000));
      if (runId !== wechatPollRun.current) return;
      let r:
        | { status?: string; connectionStored?: boolean; redirectHost?: string }
        | null = null;
      try {
        const params = new URLSearchParams({ qrcode });
        if (host) params.set("host", host);
        if (wechatVerifyCode) params.set("verify_code", wechatVerifyCode);
        if (wechatAdd.current) params.set("add", "1");
        const res = await fetch(`/api/connect/wechat/status?${params.toString()}`);
        if (res.ok) r = await res.json();
        else if (res.status >= 400 && res.status < 500) {
          // a 4xx will not fix itself on the next poll; stop and show why
          const message = ((await res.json().catch(() => ({}))) as { error?: string }).error;
          setWechatStatus(message ?? "WeChat connect failed. Try again.");
          setWechatQr(null);
          setWechatVerifyCode(null);
          return;
        }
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
      if (r?.status === "owned_by_another_user") {
        setWechatStatus("This WeChat is already linked to another BriefCheck account.");
        setWechatQr(null);
        return;
      }
      if (r?.status) setWechatStatus(r.status === "scaned" ? "Scanned — confirm on your phone." : "Waiting for the scan…");
    }
  }

  if (!signedIn || data === null) return null;

  // "access expired" only for a provider with NO working connection: an
  // error row next to a new active one (a re-scan) is stale, not broken —
  // shared, unit-tested logic
  const needsReconnect = connectionNeedsReconnect(data.connections);
  const waiting = data.pending.length + data.items.length;

  // the Campaigns view keeps only the inbox bar: the connect cards and their
  // states (sync button, QR flow, connect notes) are the Apps tab's
  if (view === "campaigns") {
    return (
      <section className="mt-5">
        <div className="mt-3 flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          <Link href="/inbox" className="flex min-w-0 flex-grow items-center gap-2">
            <span className="flex-grow text-[13px] font-semibold">
              {waiting > 0 ? t("{n} waiting in your inbox", { n: waiting }) : t("Inbox — nothing waiting")}
            </span>
          </Link>
          {CHANNEL_BADGES.map(({ key, label, className }) => {
            const n = data.pending.filter((c) => c.provider === key).length;
            if (n === 0) return null;
            return (
              <Link
                key={key}
                href={`/inbox?app=${label}`}
                className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold text-white ${className}`}
                title={t("{n} waiting on {app}", { n, app: label })}
              >
                {label}
              </Link>
            );
          })}
          <Link href="/inbox" aria-label="open inbox">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#525252" strokeWidth="2" aria-hidden="true">
              <path d="M9 18l6-6-6-6" />
            </svg>
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="mt-5">
      <div className="flex items-center justify-between">
        <h2 className="text-[11px] font-bold uppercase tracking-wide text-neutral-700">{t("Your apps")}</h2>
        {/* Sync now only while something is connected (revoked rows do not count) */}
        {connectedCount(data.connections) > 0 && (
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
            {busy ? t("Syncing…") : t("Sync now")}
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{t(error)}</p>}
      {connectError && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm">{t(connectError)}</p>}
      {needsReconnect && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm">
          {needsReconnect.provider === "instagram" ? t("Reconnect Instagram — its access expired.") : t("Reconnect a connection — its access expired.")}
        </p>
      )}

      {whatsappLink && (
        <p className="mt-2 rounded-lg border p-2 text-sm">{t("Opening the WhatsApp Business setup link…")}</p>
      )}
      {wechatQr && (
        <div className="mt-2 rounded-lg border p-3 text-sm">
          <p>{t("Scan this in WeChat to connect your ClawBot:")}</p>
          {/* a PNG data URL the API renders from the link iLink returns; next/image cannot optimize it */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={wechatQr.img} alt={t("WeChat login QR code")} className="mt-2 h-48 w-48" />
          <a href={wechatQr.url} className="mt-2 inline-block text-[13px] font-semibold underline">
            {t("On this phone? Open in WeChat")}
          </a>
        </div>
      )}
      {wechatStatus?.includes("verification code") && wechatQr && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (wechatVerifyCode) pollWeChatStatus(wechatPollRun.current, wechatQr.qrcode);
          }}
        >
          <input
            inputMode="numeric"
            pattern="\d*"
            value={wechatVerifyCode ?? ""}
            onChange={(e) => setWechatVerifyCode(e.target.value)}
            placeholder={t("Enter the number shown in WeChat")}
            className="rounded-lg border px-2 py-1 text-sm"
            aria-label={t("Enter the number shown in WeChat")}
          />
          <button type="submit" className="rounded-lg border px-3 py-1.5 text-sm">
            {t("Submit")}
          </button>
        </form>
      )}
      {wechatStatus && <p className="mt-2 text-sm text-neutral-600">{t(wechatStatus)}</p>}
      {connectedNote && <p className="mt-2 text-sm text-green-700">{t(connectedNote)}</p>}

      <ul className="mt-2 divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {PROVIDERS.map((p) => {
          const ofProvider = data.connections.filter((c) => c.provider === p.key);
          // the working row (active, else newest), and "broken" only when the
          // provider has no active connection — shared, unit-tested logic
          const { connection: conn, broken } = connectionCardState(ofProvider);
          // several accounts of one app: every active row's handle, the
          // newest sync clock among them (unit-tested helper)
          const { handles, newestSyncedAt } = identityLine(ofProvider);
          const style = APP_STYLE[p.key];
          // every account she has on this app that still works or needs a
          // reconnect (revoked rows are her disconnects: not listed)
          const accounts = ofProvider.filter((c) => c.status === "active");
          const many = accounts.length > 1;
          const startConnect = (add: boolean) => {
            if (p.key === "whatsapp_business") startWhatsApp(add);
            else connectWeChat(add);
          };
          const connectButton = (label: string) =>
            p.key === "instagram" ? (
              <a href={p.connect ?? "#"} className={CONNECT_BUTTON}>
                {label}
              </a>
            ) : (
              <button onClick={() => startConnect(false)} disabled={busy} className={CONNECT_BUTTON}>
                {label}
              </button>
            );
          // one account's label: IG handle, WA phone number, WeChat bot tag
          const accountLabel = (c: (typeof accounts)[number]) =>
            c.provider === "wechat"
              ? `${c.display_name ?? "WeChat"} ${shortSender(c.external_account_id)}`.trim()
              : badgeIdentity(c) || p.label;
          const accountClock = (c: (typeof accounts)[number]) =>
            c.provider === "whatsapp_business"
              ? `${t("Realtime push")}${activityAgo(data.lastActivity?.[c.id], t)}`
              : syncedAgo(c.last_synced_at, t);
          const confirmKey = (connectionId?: string) => (connectionId ? `${p.key}:${connectionId}` : p.key);
          const disconnectLink = (label: string, connectionId?: string) =>
            confirmDisconnect !== confirmKey(connectionId) && (
              <button
                onClick={() => {
                  setConfirmDisconnect(confirmKey(connectionId));
                  setDisconnectError(null);
                }}
                disabled={busy}
                className="text-[11px] text-neutral-500 underline disabled:opacity-50"
              >
                {label}
              </button>
            );
          // the confirm for the whole app or for one account, inline in the card
          const pendingConfirm =
            confirmDisconnect === p.key
              ? { connectionId: undefined as string | undefined, name: p.label }
              : confirmDisconnect?.startsWith(`${p.key}:`)
                ? (() => {
                    const id = confirmDisconnect.slice(p.key.length + 1);
                    const c = accounts.find((a) => a.id === id);
                    return { connectionId: id, name: c ? `${p.label} (${accountLabel(c)})` : p.label };
                  })()
                : null;
          return (
            <li key={p.key} className="px-3 py-2.5">
              <div className="flex items-start gap-2.5">
                <span className="pt-0.5">
                  <BrandLogo provider={p.key} />
                </span>
                <span className="min-w-0 flex-grow pt-0.5">
                  <span className="block text-[14px] font-semibold text-neutral-900">{p.label}</span>
                  <span className={`block truncate text-[12px] ${broken ? "text-amber-800" : "text-neutral-700"}`}>
                    {!conn
                      ? t(style.hint)
                      : broken
                        ? t("Access expired — reconnect")
                        : many
                          ? t("{n} accounts", { n: accounts.length })
                          : conn.provider === "whatsapp_business"
                            ? `${badgeIdentity(conn)} · ${t("Realtime push")}${activityAgo(data.lastActivity?.[conn.id], t)}`
                            : handles
                              ? `${handles} · ${syncedAgo(newestSyncedAt, t)}`
                              : `${accountLabel(conn)} · ${syncedAgo(conn.last_synced_at, t)}`}
                  </span>
                </span>
                {/* the app's button, and Disconnect right under it */}
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {!conn ? (
                    connectButton(t("Connect"))
                  ) : broken ? (
                    connectButton(t("Reconnect"))
                  ) : (
                    <span className="flex items-center gap-1 rounded-full bg-green-100 px-2.5 py-1 text-[12px] font-semibold text-green-800">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                        <path d="M5 12l5 5L20 7" />
                      </svg>
                      {t("Connected")}
                    </span>
                  )}
                  {conn && disconnectLink(many ? t("Disconnect all") : t("Disconnect"))}
                </span>
              </div>

              {/* several accounts: one line each, with its own Disconnect */}
              {many && (
                <ul className="mt-2 space-y-1 border-l-2 border-neutral-100 pl-3 ml-1">
                  {accounts.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 text-[12px]">
                      <span className="min-w-0 flex-grow truncate text-neutral-800">
                        <span className="font-semibold">{accountLabel(c)}</span>
                        <span className="text-neutral-600"> · {accountClock(c)}</span>
                      </span>
                      {disconnectLink(t("Disconnect"), c.id)}
                    </li>
                  ))}
                </ul>
              )}

              {/* another account of the same app, e.g. a second Instagram;
                  WhatsApp Business takes one number per BriefCheck account */}
              {conn && !broken && !pendingConfirm && p.key === "whatsapp_business" && (
                <p className="mt-1.5 text-[11px] text-neutral-500">
                  {t("One WhatsApp Business number per account. To use another number, disconnect this one first.")}
                </p>
              )}
              {conn && !broken && !pendingConfirm && p.key !== "whatsapp_business" && (
                p.key === "instagram" ? (
                  <a href={p.connect ?? "#"} className="mt-1.5 inline-block text-[12px] font-semibold text-neutral-800 underline">
                    {t("+ Add another account")}
                  </a>
                ) : (
                  <button
                    onClick={() => startConnect(true)}
                    disabled={busy}
                    className="mt-1.5 text-[12px] font-semibold text-neutral-800 underline disabled:opacity-50"
                  >
                    {t("+ Add another account")}
                  </button>
                )
              )}
              {conn && !broken && p.key === "instagram" && !pendingConfirm && (
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  {t("Pick the other account on the Instagram page. If it signs you in to the same one, log out of Instagram in this browser first.")}
                </p>
              )}

              {pendingConfirm && (
                <div className="mt-2.5 rounded-lg border border-neutral-300 bg-[#FBFAF8] px-3 py-2.5">
                  <p className="text-[13px] leading-snug text-neutral-900">
                    {t("Disconnect {app}? BriefCheck stops reading it. Campaigns and notes you already have stay.", {
                      app: pendingConfirm.name,
                    })}
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      onClick={() => disconnect(p.key, pendingConfirm.connectionId)}
                      disabled={busy}
                      className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[13px] font-semibold text-red-600 disabled:opacity-50"
                    >
                      {t("Disconnect")}
                    </button>
                    <button
                      onClick={() => setConfirmDisconnect(null)}
                      disabled={busy}
                      className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-neutral-800 disabled:opacity-50"
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                </div>
              )}
              {disconnectedNote === p.key && (
                <p className="mt-1.5 text-[12px] text-green-700">{t("{app} disconnected.", { app: p.label })}</p>
              )}
              {skippedNote && p.key === "instagram" && (
                <p className="mt-1.5 text-[12px] text-green-700">{t(skippedNote, { n: skippedCount })}</p>
              )}
              {disconnectError && pendingConfirm && (
                <p className="mt-1.5 text-[12px] text-red-600">{t(disconnectError)}</p>
              )}

              {p.key === "whatsapp_business" && askWhatsApp && (
                <div className="mt-2.5 rounded-lg border border-neutral-300 bg-[#FBFAF8] px-3 py-2.5">
                  <p className="text-[13px] font-semibold text-neutral-900">{t("Allow BriefCheck to read your WhatsApp Business chats?")}</p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] leading-snug text-neutral-800">
                    <li>{t("New chats show up in your Inbox first. Nothing is read until you say yes to that chat.")}</li>
                    <li>{t("Names and phone numbers are masked before the AI reads anything.")}</li>
                    <li>{t("BriefCheck never sends a message for you.")}</li>
                  </ul>
                  <p className="mt-1.5 text-[11px] text-neutral-700">{t("You only need to answer this once.")}</p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      onClick={allowWhatsApp}
                      disabled={busy}
                      className="flex-grow rounded-lg bg-neutral-900 px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                    >
                      {t("Allow and continue")}
                    </button>
                    <button
                      onClick={() => setAskWhatsApp(false)}
                      className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[13px] font-semibold text-neutral-800"
                    >
                      {t("Not now")}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <p className="mt-3 text-[11px] text-neutral-600">
        {waiting > 0
          ? t("{n} waiting in your inbox", { n: waiting })
          : t("Inbox — nothing waiting")}{" "}
        <Link href="/inbox" className="font-semibold underline">
          {t("Open the inbox")}
        </Link>
      </p>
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
