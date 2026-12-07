"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { bestCampaignMatch } from "@/lib/campaignMatch";
import { needsReconnect as connectionNeedsReconnect } from "@/lib/connectionStatus";
import { LangToggle, useLang } from "@/lib/i18n";
import { shortSender } from "@/lib/wechatGroups";

/**
 * The inbox: everything waiting for her answer, from the apps she synced.
 *  - "consent": a new person on a synced channel, known by who/when only —
 *    the chat is NOT read. She answers once (yes or no) and the card never
 *    comes back. Yes first asks which campaign: a new one she names, or one
 *    she already has. The inbox stays open; nothing navigates away.
 *  - "assign": a forwarded note (WeChat) waiting to be filed under a campaign.
 * Order: strangers first (the API sorts), then notes.
 * Connecting apps happens on the home page; this page only answers.
 * ?sample=1 shows made-up items so the layout can be reviewed without data.
 */

type Deal = { id: string; client_name: string };

type ConsentItem = {
  kind: "consent";
  id: string;
  app: string;
  handle: string;
  reason: string;
  /** the brand read from /api/inbox: likely brand, and why */
  likely: boolean;
  why: string[];
  /** name and handle, for matching a campaign */
  names: (string | null)[];
  /** its first message was checked (she turned the check on) */
  prescreened: boolean;
};

type AssignItem = {
  kind: "assign";
  id: string;
  /** every note on this card (one WeChat sender), filed together */
  itemIds?: string[];
  app: string;
  from: string;
  count: number;
  when: string;
  preview: string[];
};

type Item = ConsentItem | AssignItem;

type InboxResponse = {
  connections: { id: string; provider: string; display_name: string | null; status: string; external_account_id?: string | null }[];
  pending: {
    id: string;
    provider: string | null;
    peer_name: string | null;
    peer_handle: string | null;
    peer_follows: boolean | null;
    follows_peer: boolean | null;
    last_message_at: string | null;
    brand?: { score: number; likely: boolean; reasons: string[] };
    prescreen_work?: boolean | null;
  }[];
  /** one card per WeChat sender: its note ids, count and newest previews */
  items: {
    id: string;
    itemIds?: string[];
    kind: string | null;
    sender?: string | null;
    count?: number;
    preview: string;
    previews?: string[];
    createdAt: string;
  }[];
  deals: Deal[];
};

const SAMPLE_ITEMS: Item[] = [
  {
    kind: "consent",
    id: "s1",
    app: "IG",
    handle: "glowbeauty.my",
    reason: "You don't follow each other · 14:02",
    likely: true,
    why: ["Business or creator account", "12k followers", "Profile says “official”"],
    names: ["Glow Beauty", "glowbeauty.my"],
    prescreened: false,
  },
  {
    kind: "consent",
    id: "s4",
    app: "IG",
    handle: "letsgo_5678",
    reason: "You don't follow each other · 13:40",
    likely: false,
    why: [],
    names: [null, "letsgo_5678"],
    prescreened: false,
  },
  {
    kind: "assign",
    id: "s2",
    app: "WA",
    from: "Xiao Xuan",
    count: 4,
    when: "14:20",
    preview: ["你需要多少天呢", "两天可以吗", "可以的"],
  },
  {
    kind: "assign",
    id: "s3",
    app: "XHS",
    from: "Screenshot",
    count: 1,
    when: "yesterday 19:46",
    preview: [],
  },
];

const APP_LABEL: Record<string, string> = {
  instagram: "IG",
  whatsapp_business: "WA",
  wechat: "WeChat",
};

const APP_COLOUR: Record<string, string> = {
  WA: "bg-green-700",
  IG: "bg-purple-700",
  XHS: "bg-red-700",
  WeChat: "bg-emerald-600",
};

function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return time;
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

function followReason(peerFollows: boolean | null, followsPeer: boolean | null): string {
  if (peerFollows === false && followsPeer === false) return "You don't follow each other";
  if (peerFollows === true && followsPeer === true) return "You follow each other";
  if (peerFollows === true) return "They follow you";
  if (followsPeer === true) return "You follow them";
  return "New chat";
}

function toItems(data: InboxResponse): Item[] {
  const consent: Item[] = data.pending.map((c) => ({
    kind: "consent",
    id: c.id,
    app: APP_LABEL[c.provider ?? ""] ?? "Chat",
    handle: c.peer_name || c.peer_handle || "Someone",
    reason: [followReason(c.peer_follows, c.follows_peer), when(c.last_message_at)].filter(Boolean).join(" · "),
    likely: c.brand?.likely ?? false,
    why: c.brand?.reasons ?? [],
    names: [c.peer_name, c.peer_handle],
    prescreened: c.prescreen_work != null,
  }));
  // several senders: each card names its sender by a short id tag
  const manySenders = new Set(data.items.map((i) => i.sender ?? "")).size > 1;
  const notes: Item[] = data.items.map((i) => {
    const count = i.count ?? 1;
    const base = i.kind === "image" ? (count === 1 ? "Screenshot" : "Screenshots") : count === 1 ? "WeChat note" : "WeChat notes";
    return {
      kind: "assign",
      id: i.id,
      itemIds: i.itemIds ?? [i.id],
      app: "WeChat",
      from: manySenders && i.sender ? `${base} · ${shortSender(i.sender)}` : base,
      count,
      when: when(i.createdAt),
      preview: i.previews ?? (i.preview ? [i.preview] : []),
    };
  });
  return [...consent, ...notes];
}

/** /api/sync answers 200 even when a channel failed; collect those errors. */
async function syncErrors(res: Response): Promise<string | null> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    results?: { provider: string; ok: boolean; error?: string }[];
  };
  if (!res.ok) return body.error ?? "sync failed";
  const failed = (body.results ?? []).filter((r) => !r.ok);
  if (failed.length === 0) return null;
  return failed.map((r) => `${APP_LABEL[r.provider] ?? r.provider} sync failed: ${r.error ?? "unknown error"}`).join(" · ");
}

function InboxBody() {
  const { t } = useLang();
  /** a " · "-joined line from the data, translated part by part */
  const tr = (line: string) =>
    line
      .split(" · ")
      .map((part) => {
        const y = part.match(/^yesterday (.+)$/);
        if (y) return t("yesterday {time}", { time: y[1] });
        const f = part.match(/^(\S+) followers$/);
        if (f) return t("{n} followers", { n: f[1] });
        const p = part.match(/^Profile says (.+)$/);
        if (p) return t("Profile says {words}", { words: p[1] });
        const m = part.match(/^First message: (.+)$/);
        if (m) return t("First message: {why}", { why: m[1] });
        return t(part);
      })
      .join(" · ");
  const searchParams = useSearchParams();
  const sample = searchParams.get("sample") === "1";
  /** channel filter set by the home-page chips: IG / WA / 微信, or all */
  const appFilter = searchParams.get("app");
  const [data, setData] = useState<InboxResponse | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [choice, setChoice] = useState<string>("new");
  const [newName, setNewName] = useState("");
  const [picking, setPicking] = useState<string | null>(null);
  const [filedNote, setFiledNote] = useState<{ dealId: string; name: string; warning?: string | null } | null>(null);
  // the optional first-message check (off by default)
  const [prescreen, setPrescreen] = useState<boolean | null>(null);
  const [askPrescreen, setAskPrescreen] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/inbox");
    if (res.status === 401) {
      setSignedOut(true);
      return;
    }
    if (!res.ok) {
      setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not load the inbox");
      return;
    }
    setData(await res.json());
  }, []);

  const sync = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const message = await syncErrors(res);
      if (message) setError(message);
    } catch {
      // offline: the inbox still shows what is stored
    } finally {
      setSyncing(false);
      await load();
    }
  }, [load]);

  useEffect(() => {
    if (sample) return;
    load();
    sync();
    fetch("/api/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && !d.unavailable && setPrescreen(d.prescreen === true))
      .catch(() => {});
  }, [sample, load, sync]);

  async function savePrescreen(on: boolean) {
    setError(null);
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prescreen: on }),
    });
    if (!res.ok) {
      setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not save the setting");
      return;
    }
    setPrescreen(on);
    setAskPrescreen(false);
  }

  function startPicking(item: ConsentItem) {
    setOpen(null);
    setPicking(item.id);
    // a campaign whose name shares a word with the person's is chosen for her
    setChoice(bestCampaignMatch(item.names, deals) ?? "new");
    setNewName(item.handle === "Someone" ? "" : item.handle);
  }

  async function decide(id: string, decision: "yes" | "no") {
    setError(null);
    setFiledNote(null);
    setBusyId(id);
    const target =
      decision === "no"
        ? {}
        : choice === "new"
          ? { newDealName: newName.trim() }
          : { dealId: choice };
    try {
      const res = await fetch("/api/inbox/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: id, decision, ...target }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not save your answer");
        await load();
        return;
      }
      const r = (await res.json()) as { dealId?: string };
      if (decision === "yes" && r.dealId) {
        const name = choice === "new" ? newName.trim() || t("the new campaign") : deals.find((d) => d.id === choice)?.client_name ?? t("your campaign");
        setFiledNote({ dealId: r.dealId, name });
      }
      setPicking(null);
      setChoice("new");
      setNewName("");
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function fileIt(itemId: string, itemIds?: string[]) {
    setError(null);
    setBusyId(itemId);
    // a card holds every note one sender sent: they are filed together
    const which = itemIds && itemIds.length > 0 ? { itemIds } : { itemId };
    try {
      const res = await fetch("/api/inbox/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          choice === "new" ? { ...which, newDealName: newName.trim() || "WeChat chat" } : { ...which, dealId: choice }
        ),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not file it");
        return;
      }
      const r = (await res.json()) as { dealId?: string; warning?: string | null };
      // the item is filed either way; a one-sided parse is shown, not hidden
      const name = choice === "new" ? newName.trim() || "WeChat chat" : deals.find((d) => d.id === choice)?.client_name ?? t("your campaign");
      setFiledNote({ dealId: r.dealId ?? "", name, warning: r.warning ?? null });
      setOpen(null);
      setChoice("new");
      setNewName("");
      await load();
    } finally {
      setBusyId(null);
    }
  }

  const items: Item[] = sample ? SAMPLE_ITEMS : data ? toItems(data) : [];
  const deals: Deal[] = data?.deals ?? [];
  const synced = (data?.connections ?? []).filter((c) => c.status === "active");
  // "access expired" only for a provider with NO working connection: an
  // error row next to a new active one (a re-scan) is stale, not broken —
  // shared, unit-tested logic
  const needsReconnect = connectionNeedsReconnect(data?.connections ?? []);

  const consentItems = items
    .filter((i): i is ConsentItem => i.kind === "consent")
    .filter((i) => !appFilter || i.app === appFilter);
  const likelyItems = consentItems.filter((i) => i.likely);
  const otherItems = consentItems.filter((i) => !i.likely);
  const noteItems = items.filter((i) => i.kind === "assign");

  // asked on the page, not with confirm(): in-app browsers can suppress it
  const [askNoAll, setAskNoAll] = useState(false);
  async function noToAll() {
    setAskNoAll(false);
    setError(null);
    setBusyId("all");
    try {
      for (const item of otherItems) {
        const res = await fetch("/api/inbox/decide", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: item.id, decision: "no" }),
        });
        if (!res.ok && res.status !== 409) {
          setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "could not save your answer");
          break;
        }
      }
    } finally {
      setBusyId(null);
      await load();
    }
  }


/** Render consent cards grouped by channel: a coloured chip per group, so
 *  Instagram and WhatsApp cards each sit under their own label. */
  const renderGrouped = (list: ConsentItem[]) => {
    const groups: { app: string; cards: ConsentItem[] }[] = [];
    for (const item of list) {
      const g = groups.find((x) => x.app === item.app);
      if (g) g.cards.push(item);
      else groups.push({ app: item.app, cards: [item] });
    }
    return groups.map((g) => (
      <div key={g.app} className="space-y-2">
        <p className="pt-1 text-[11px] font-bold uppercase tracking-wide text-neutral-500">
          <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[g.app] ?? "bg-neutral-700"}`}>
            {g.app}
          </span>
          {g.cards.length}
        </p>
        {g.cards.map(renderItem)}
      </div>
    ));
  };

  const renderItem = (item: Item) =>
          item.kind === "consent" ? (
            <div key={item.id} className="rounded-xl border border-dashed border-neutral-400 bg-white px-3 py-3">
              <div className="flex items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                  {item.app}
                </span>
                <span className="min-w-0 flex-grow truncate text-[13px] font-semibold">{t("{name} messaged you", { name: item.handle })}</span>
                {item.likely && (
                  <span className="shrink-0 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-green-800">
                    {t("Likely brand")}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-neutral-700">{tr(item.reason)}</p>
              {item.why.length > 0 && (
                <p className="mt-1 text-[11px] leading-snug text-neutral-800">
                  <span className="font-semibold">{t("Why: ")}</span>
                  {tr(item.why.join(" · "))}
                </p>
              )}
              <p className="mt-2 text-[13px] font-semibold">{t("Is this a brand conversation?")}</p>
              <p className="mt-0.5 text-[11px] leading-snug text-neutral-700">
                {item.prescreened
                  ? t("We only checked their first message to sort it. Say no and we won't read any more.")
                  : t("We have not read this conversation. Say no and we never will.")}
              </p>
              {picking === item.id ? (
                <>
                  <p className="mt-3 text-[12px] font-semibold">{t("Which campaign?")}</p>
                  <div className="mt-1.5 space-y-1.5">
                    <label
                      className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                        choice === "new" ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-dashed border-neutral-400"
                      }`}
                    >
                      <input
                        type="radio"
                        name={`consent-${item.id}`}
                        checked={choice === "new"}
                        onChange={() => setChoice("new")}
                        className="accent-neutral-900"
                      />
                      <span className="text-[12px] font-medium text-neutral-700">{t("Create a new campaign")}</span>
                    </label>
                    {choice === "new" && (
                      <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder={t("Campaign name, e.g. Glow Serum launch")}
                        aria-label={t("New campaign name")}
                        className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-[12px]"
                      />
                    )}
                    {deals.length > 0 && (
                      <p className="pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                        {t("Or add to an existing campaign")}
                      </p>
                    )}
                    {deals.map((d) => (
                      <label
                        key={d.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                          choice === d.id ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-neutral-200"
                        }`}
                      >
                        <input
                          type="radio"
                          name={`consent-${item.id}`}
                          checked={choice === d.id}
                          onChange={() => setChoice(d.id)}
                          className="accent-neutral-900"
                        />
                        <span className="min-w-0 flex-grow truncate text-[12px] font-medium">{d.client_name}</span>
                      </label>
                    ))}
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => !sample && decide(item.id, "yes")}
                      disabled={sample || busyId === item.id || (choice === "new" && !newName.trim())}
                      className="flex-grow rounded-lg bg-neutral-900 px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-40"
                    >
                      {busyId === item.id ? t("Recording…") : t("Start recording")}
                    </button>
                    <button
                      onClick={() => setPicking(null)}
                      disabled={busyId === item.id}
                      className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[12px] font-semibold text-neutral-600"
                    >
                      {t("Back")}
                    </button>
                  </div>
                </>
              ) : (
                <div className="mt-2.5 flex gap-2">
                  <button
                    onClick={() => startPicking(item)}
                    className="flex-grow rounded-lg bg-neutral-900 px-3 py-2 text-[12px] font-semibold text-white"
                  >
                    {t("Yes, start recording")}
                  </button>
                  <button
                    onClick={() => !sample && decide(item.id, "no")}
                    disabled={busyId === item.id}
                    className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[12px] font-semibold text-neutral-600 disabled:opacity-50"
                  >
                    {t("No")}
                  </button>
                </div>
              )}
            </div>
          ) : open === item.id ? (
            <div key={item.id} className="rounded-xl border border-neutral-900 bg-white px-3 py-3">
              <div className="flex items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                  {item.app}
                </span>
                <span className="text-[13px] font-semibold">{item.from}</span>
                <span className="flex-grow text-[11px] text-neutral-700">
                  {t(item.count === 1 ? "{n} message" : "{n} messages", { n: item.count })} · {tr(item.when)}
                </span>
              </div>
              {item.preview.length > 0 && (
                <div className="mt-2 rounded-lg bg-neutral-100 px-2.5 py-2 text-[11px] leading-relaxed text-neutral-600">
                  {item.preview.map((line, i) => <p key={i}>{line}</p>)}
                </div>
              )}

              <p className="mt-3 text-[12px] font-semibold">{t("Which campaign?")}</p>
              <div className="mt-1.5 space-y-1.5">
                {deals.map((d) => (
                  <label
                    key={d.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      choice === d.id ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-neutral-200"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`campaign-${item.id}`}
                      checked={choice === d.id}
                      onChange={() => setChoice(d.id)}
                      className="accent-neutral-900"
                    />
                    <span className="min-w-0 flex-grow truncate text-[12px] font-medium">{d.client_name}</span>
                  </label>
                ))}
                <label
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                    choice === "new" ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-dashed border-neutral-400"
                  }`}
                >
                  <input
                    type="radio"
                    name={`campaign-${item.id}`}
                    checked={choice === "new"}
                    onChange={() => setChoice("new")}
                    className="accent-neutral-900"
                  />
                  <span className="text-[12px] font-medium text-neutral-600">{t("Start a new campaign")}</span>
                </label>
                {choice === "new" && (
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t("Brand or client name")}
                    aria-label={t("New campaign name")}
                    className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-[12px]"
                  />
                )}
              </div>

              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => !sample && fileIt(item.id, item.itemIds)}
                  disabled={sample || busyId === item.id}
                  className="flex-grow rounded-lg bg-neutral-900 px-3 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
                >
                  {busyId === item.id ? t("Filing…") : t("File it")}
                </button>
                <button
                  onClick={() => setOpen(null)}
                  className="rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-[12px] font-semibold text-neutral-600"
                >
                  {t("Close")}
                </button>
              </div>
            </div>
          ) : (
            <button
              key={item.id}
              onClick={() => {
                setPicking(null);
                setOpen(item.id);
                setChoice("new");
                setNewName("");
              }}
              className="flex w-full items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-left"
            >
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                {item.app}
              </span>
              <span className="min-w-0 flex-grow">
                <span className="block truncate text-[13px] font-semibold">
                  {t(item.from)} · {t(item.count === 1 ? "{n} message" : "{n} messages", { n: item.count })}
                </span>
                <span className="block text-[11px] text-neutral-700">{tr(item.when)} · {t("not filed yet")}</span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#525252" strokeWidth="2" className="shrink-0" aria-hidden="true">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          );

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-16">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2.5 border-b border-neutral-200 bg-white px-4 py-3">
        <Link href="/" aria-label="Back to campaigns" className="shrink-0 text-neutral-900">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </Link>
        <h1 className="flex-grow text-[15px] font-semibold">{t("Inbox")}</h1>
        <LangToggle />
        {!sample && (
          <button
            onClick={sync}
            disabled={syncing}
            className="text-[11px] font-medium text-neutral-700 underline disabled:no-underline disabled:opacity-60"
          >
            {syncing ? t("Syncing…") : t("Sync")}
          </button>
        )}
        {items.length > 0 && (
          <span className="rounded-full bg-amber-700 px-2 py-0.5 text-[11px] font-bold text-white">{items.length}</span>
        )}
      </header>

      <p className="mt-3 text-[11px] leading-snug text-neutral-700">
        {t("New people from the apps you synced land here. Answer each one once: yes starts recording the campaign, no and you won't see them again.")}
      </p>

      {!sample && prescreen !== null && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-grow">
              <span className="block text-[13px] font-semibold text-neutral-900">{t("Check first messages")}</span>
              <span className="block text-[11px] leading-snug text-neutral-700">
                {prescreen
                  ? t("On — new chats are sorted by whether their first message is about work.")
                  : t("Off — sorting uses public profile signs only.")}
              </span>
            </span>
            <button
              role="switch"
              aria-checked={prescreen}
              aria-label={t("Check first messages")}
              onClick={() => (prescreen ? savePrescreen(false) : setAskPrescreen(true))}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${prescreen ? "bg-neutral-900" : "bg-neutral-300"}`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${prescreen ? "left-[22px]" : "left-0.5"}`}
              />
            </button>
          </div>
          {askPrescreen && (
            <div className="mt-2.5 rounded-lg bg-[#FBFAF8] px-3 py-2.5">
              <p className="text-[12px] font-semibold text-neutral-900">{t("Turn on first-message checks?")}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-snug text-neutral-800">
                <li>{t("For each new chat, BriefCheck reads only the other person's first message, with names and numbers masked.")}</li>
                <li>{t("It keeps a yes/no and a few words (like “asks about a paid Reel”), never the message.")}</li>
                <li>{t("It applies to chats that arrive from now on. You can turn it off any time.")}</li>
              </ul>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => savePrescreen(true)}
                  className="flex-grow rounded-lg bg-neutral-900 px-3 py-1.5 text-[12px] font-semibold text-white"
                >
                  {t("Turn on")}
                </button>
                <button
                  onClick={() => setAskPrescreen(false)}
                  className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-neutral-800"
                >
                  {t("Keep off")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!sample && synced.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {synced.map((c) => (
            <span
              key={c.id}
              className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[APP_LABEL[c.provider] ?? ""] ?? "bg-neutral-700"}`}
            >
              {APP_LABEL[c.provider] ?? c.provider}
              {(() => {
                // IG shows the username (display_name); WhatsApp's identity is
                // the phone number kept in external_account_id
                const id = c.provider === "whatsapp_business"
                  ? c.display_name ?? c.external_account_id
                  : c.display_name;
                return id ? ` · ${id}` : "";
              })()}
            </span>
          ))}
        </div>
      )}

      {sample && (
        <p className="mt-2 rounded bg-blue-50 px-2.5 py-1.5 text-[11px] leading-snug text-blue-800">
          {t("Sample items — these are made up, to show the layout.")}
        </p>
      )}
      {filedNote && (
        <div className="mt-2 rounded bg-green-50 px-2.5 py-1.5 text-[11px] leading-snug text-green-800">
          <p>
            {t("Recording into {name}.", { name: filedNote.name })}{" "}
            {filedNote.dealId && <Link href={`/deal/${filedNote.dealId}`} className="font-semibold underline">{t("Open campaign")}</Link>}
          </p>
          {filedNote.warning && <p className="mt-1 text-amber-800">{t(filedNote.warning)}</p>}
        </div>
      )}
      {error && <p className="mt-2 rounded bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-700">{t(error)}</p>}
      {needsReconnect && (
        <p className="mt-2 rounded bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-800">
          {t("{app} access expired —", { app: APP_LABEL[needsReconnect.provider] ?? needsReconnect.provider })}{" "}
          <Link href="/" className="font-semibold underline">{t("reconnect it on the home page")}</Link>.
        </p>
      )}
      {signedOut && (
        <p className="mt-2 text-[12px] text-neutral-600">
          <Link href="/login" className="font-semibold underline">{t("Sign in")}</Link> {t("to see your inbox.")}
        </p>
      )}

      {data && !sample && (() => {
        const counts: Record<string, number> = {};
        for (const c of data.pending) {
          const app = c.provider === "instagram" ? "IG" : c.provider === "whatsapp_business" ? "WA" : c.provider === "wechat" ? "微信" : null;
          if (app) counts[app] = (counts[app] ?? 0) + 1;
        }
        const apps = Object.entries(counts).filter(([, n]) => n > 0);
        if (apps.length === 0) return null;
        return (
          <div className="mt-3 flex items-center gap-1.5">
            <Link
              href="/inbox"
              className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${!appFilter ? "bg-neutral-900 text-white" : "border border-neutral-300 bg-white text-neutral-800"}`}
            >
              {t("All")} {data.pending.length}
            </Link>
            {apps.map(([app, n]) => (
              <Link
                key={app}
                href={`/inbox?app=${app}`}
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${appFilter === app ? "bg-neutral-900 text-white" : "border border-neutral-300 bg-white text-neutral-800"}`}
              >
                {app} {n}
              </Link>
            ))}
          </div>
        );
      })()}

      <div className="mt-3 space-y-2">
        {likelyItems.length > 0 && (
          <p className="pt-1 text-[11px] font-bold uppercase tracking-wide text-green-800">
            {t("Likely brand")} · {likelyItems.length}
          </p>
        )}
        {renderGrouped(likelyItems)}

        {noteItems.map(renderItem)}

        {otherItems.length > 0 && (
          <details open={likelyItems.length === 0} className="rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
            <summary className="cursor-pointer text-[13px] font-semibold text-neutral-900">
              {t("Other chats")} · {otherItems.length}
            </summary>
            <p className="mt-1.5 text-[11px] leading-snug text-neutral-700">
              {t("No brand signs on these. Brands sometimes write from a personal account or through an agent, so check before you say no.")}
            </p>
            <div className="space-y-1.5">{renderGrouped(otherItems)}</div>
            {!sample &&
              (askNoAll ? (
                <div className="mt-2 rounded-lg border border-neutral-300 bg-[#FBFAF8] p-2">
                  <p className="text-[12px] font-medium leading-snug text-neutral-900">
                    {t("Say no to all {n} other chats? You won't see them again.", { n: otherItems.length })}
                  </p>
                  <div className="mt-1.5 flex gap-2">
                    <button
                      onClick={noToAll}
                      disabled={busyId !== null}
                      className="rounded-lg bg-neutral-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
                    >
                      {t("Confirm")}
                    </button>
                    <button
                      onClick={() => setAskNoAll(false)}
                      className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-[12px] font-medium text-neutral-700"
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setAskNoAll(true)}
                  disabled={busyId !== null}
                  className="mt-2 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-neutral-800 disabled:opacity-50"
                >
                  {t("No to all {n}", { n: otherItems.length })}
                </button>
              ))}
          </details>
        )}

        {items.length === 0 && !signedOut && (
          <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center">
            <p className="text-[12px] text-neutral-600">{data || sample ? t("Nothing waiting.") : t("Loading…")}</p>
            {data && synced.length === 0 && (
              <p className="mt-1 text-[11px] leading-snug text-neutral-600">
                {t("No apps synced yet.")} <Link href="/#apps" className="font-medium text-neutral-900 underline">{t("Connect one on the home page")}</Link>.
              </p>
            )}
            <Link href="/inbox?sample=1" className="mt-2 inline-block text-[11px] font-medium text-neutral-900 underline">
              {t("See what it looks like")}
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md p-6 text-neutral-600">Loading…</main>}>
      <InboxBody />
    </Suspense>
  );
}
