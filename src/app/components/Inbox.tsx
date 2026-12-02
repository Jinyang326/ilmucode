"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The channels inbox: connection buttons, sync, consent cards and the WeChat
 * item picker. Deliberately small — Xiao You owns the page design. It calls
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
  const [wechatQr, setWechatQr] = useState<{ img: string; qrcode: string } | null>(null);
  const [wechatStatus, setWechatStatus] = useState<string | null>(null);
  const [wechatVerifyCode, setWechatVerifyCode] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const router = useRouter();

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
      setConnectedNote("WhatsApp Business connected. New chats show up here as cards.");
    } else if (params.get("connect_failed") === "whatsapp") {
      setConnectError("WhatsApp Business didn't connect. Try again.");
    }
    // show the inbox at once; sync in the background and refresh after
    load();
    fetch("/api/sync", { method: "POST" })
      .catch(() => {})
      .finally(() => load());
  }, [signedIn, load]);

  async function syncNow() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      if (!res.ok) setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "sync failed");
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function decide(conversationId: string, decision: "yes" | "no") {
    setError(null);
    setDecidingId(conversationId);
    try {
      const res = await fetch("/api/inbox/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, decision }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not save the decision");
        return;
      }
      const r = (await res.json()) as { dealId?: string };
      await load();
      if (decision === "yes" && r.dealId) router.push(`/deal/${r.dealId}`);
    } finally {
      setDecidingId(null);
    }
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
        setConnectedNote("WhatsApp Business connected. New chats show up here as cards.");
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

  async function assign(itemId: string, dealId: string) {
    setError(null);
    const res = await fetch("/api/inbox/assign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        dealId === "new" ? { itemId, newDealName: "WeChat chat" } : { itemId, dealId }
      ),
    });
    if (!res.ok) {
      setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not assign the item");
      return;
    }
    await load();
  }

  if (!signedIn || data === null) return null;

  const connected = new Set(data.connections.map((c) => c.provider));
  const needsReconnect = data.connections.find((c) => c.status === "error");

  return (
    <section className="mt-8">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Inbox</h2>
        <button
          onClick={syncNow}
          disabled={busy}
          className="rounded-lg border px-3 py-1.5 text-sm disabled:text-neutral-400"
        >
          {busy ? "Syncing…" : "Sync now"}
        </button>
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

      <div className="mt-3 flex flex-wrap gap-2">
        {PROVIDERS.filter((p) => !connected.has(p.key)).map((p) =>
          p.key === "whatsapp_business" ? (
            <button
              key={p.key}
              onClick={connectWhatsApp}
              disabled={busy}
              className="rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50"
            >
              Connect {p.label}
            </button>
          ) : p.key === "wechat" ? (
            <button
              key={p.key}
              onClick={connectWeChat}
              disabled={busy}
              className="rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50"
            >
              Connect {p.label}
            </button>
          ) : p.connect ? (
            <a
              key={p.key}
              href={p.connect}
              className="rounded-lg border px-3 py-1.5 text-sm"
            >
              Connect {p.label}
            </a>
          ) : (
            <span key={p.key} className="rounded-lg border border-dashed px-3 py-1.5 text-sm text-neutral-400">
              Connect {p.label} (soon)
            </span>
          )
        )}
        {connected.size > 0 && (
          <span className="rounded-lg bg-neutral-100 px-3 py-1.5 text-xs text-neutral-500">
            {data.connections.map((c) => c.display_name ?? c.provider).join(", ")}
          </span>
        )}
      </div>

      <ul className="mt-3 space-y-2">
        {data.pending.map((c) => (
          <li key={c.id} className="rounded-xl border p-4">
            <p className="text-sm">
              <span className="font-medium">{c.peer_name || c.peer_handle || "Someone"}</span> messaged you.
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              {c.peer_follows === false && c.follows_peer === false
                ? "You don't follow each other."
                : c.peer_follows === true
                  ? "They follow you."
                  : ""}
              {c.last_message_at ? ` Last message ${new Date(c.last_message_at).toLocaleString()}.` : ""}
            </p>
            <p className="mt-1 text-xs text-neutral-400">We haven&apos;t read this chat.</p>
            <div className="mt-2 flex gap-2">
              <button
                onClick={() => decide(c.id, "yes")}
                disabled={decidingId === c.id}
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
              >
                Yes, start recording
              </button>
              <button
                onClick={() => decide(c.id, "no")}
                disabled={decidingId === c.id}
                className="rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50"
              >
                No
              </button>
            </div>
          </li>
        ))}
      </ul>

      {data.items.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold">Your WeChat notes</h3>
          <ul className="mt-2 space-y-2">
            {data.items.map((item) => (
              <li key={item.id} className="rounded-xl border p-4">
                <p className="text-sm">{item.preview}</p>
                <select
                  defaultValue=""
                  onChange={(e) => e.target.value && assign(item.id, e.target.value)}
                  className="mt-2 rounded-lg border px-2 py-1 text-sm"
                  aria-label={`Assign this ${item.kind ?? "note"} to a deal`}
                >
                  <option value="" disabled>
                    Assign to a deal…
                  </option>
                  <option value="new">New deal</option>
                  {data.deals.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.client_name}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
