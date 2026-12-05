"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Inbox from "./components/Inbox";
import MoneyDonut, { type DonutSlice } from "./components/MoneyDonut";
import {
  moneyTotals,
  parseMoneyHash,
  rangeOf,
  MONEY_PRESETS,
  type MoneyCard,
  type MoneyPreset,
  type MoneyQuery,
} from "@/lib/money";
import { LangToggle, useLang } from "@/lib/i18n";

type Deal = {
  id: string;
  client_name: string;
  app_source: string;
  created_at: string;
  is_demo: boolean;
  paid_at?: string | null;
  /** how much was actually paid (migration 0011); null = none recorded */
  paid_amount?: number | string | null;
  openAlerts?: number;
};

/** A deal plus the few figures the card shows. */
type Card = Deal & {
  fee: number | null;
  feeAgreed: boolean;
  /** the latest price's sentAt (the message that named the price); null = none */
  agreedAt: string | null;
  messages: number;
  from: string | null;
  to: string | null;
  missing: number;
  /** When the brand paid ("Mark as paid" on the ledger); null = not paid yet. */
  paidAt: string | null;
  /** the amount recorded when it was marked paid; null = none recorded */
  paidAmount: number | null;
};

/** A Card is one of the Money tab's rows (it carries all moneyTotals needs). */
const asMoneyCard = (c: Card): MoneyCard => c;

/** The term kinds a complete deal covers; what is absent is what costs creators. */
const EXPECTED_KINDS = ["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date"];

function rm(n: number) {
  return "RM" + (Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2));
}

function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export default function Home() {
  const { t } = useLang();
  const [cards, setCards] = useState<Card[]>([]);
  const [demoDeal, setDemoDeal] = useState<Deal | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [loadingCards, setLoadingCards] = useState(false);
  // three pages behind the bottom bar; the hash keeps the page on reload/back
  const [view, setView] = useState<"campaigns" | "apps" | "money">("campaigns");
  const [metric, setMetric] = useState<"received" | "agreed" | "expected">("agreed");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // the Money tab's range + search, kept in the #money hash so a reload or a
  // shared link holds the same view (bad values fall back to This month)
  const [moneyQuery, setMoneyQuery] = useState<MoneyQuery>(() => parseMoneyHash("#"));
  // how many apps are connected — the Campaigns view's "connect in Apps" hint
  // shows while it is 0 (the Inbox block reports it as it loads)
  const [connectedCount, setConnectedCount] = useState<number | null>(null);
  const setMoneyQueryAndHash = useCallback((next: MoneyQuery) => {
    setMoneyQuery(next);
    const params = new URLSearchParams();
    params.set("range", next.preset);
    if (next.preset === "custom") {
      if (next.from != null) params.set("from", next.from);
      if (next.to != null) params.set("to", next.to);
    }
    if (next.q !== "") params.set("q", next.q);
    const qs = params.toString();
    // also swap the hash when a non-money hash is showing, so leaving and
    // coming back keeps the selection
    window.history.replaceState(null, "", qs === "" ? "#money" : `#money?${qs}`);
  }, []);
  // the hash picks the tab on mount; OAuth / connect flows return with
  // ?connected=… or ?connect_error=… on the URL, and those land on the Apps
  // tab so the message is on screen
  useEffect(() => {
    const hash = window.location.hash;
    if (hash === "#money" || hash.startsWith("#money?")) {
      setView("money");
      setMoneyQuery(parseMoneyHash(hash));
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const connectReturn =
      params.get("connected") != null || params.get("connect_error") != null || params.get("connect_failed") != null;
    if (hash === "#apps" || connectReturn) setView("apps");
  }, []);

  function go(next: "campaigns" | "apps" | "money") {
    setView(next);
    if (next === "money") {
      setMoneyQueryAndHash(moneyQuery);
    } else {
      // the Apps and Campaigns tabs are addressable in the URL too
      window.history.replaceState(null, "", next === "apps" ? "#apps" : window.location.pathname);
    }
    window.scrollTo({ top: 0 });
  }

  useEffect(() => {
    fetch("/api/deals")
      .then((r) => r.json())
      .then(async (d) => {
        const all: Deal[] = d.deals ?? [];
        setSignedIn(Boolean(d.signedIn));
        setDemoDeal(all.find((x) => x.is_demo) ?? null);
        const mine = all.filter((x) => !x.is_demo);
        if (mine.length === 0) return;
        setLoadingCards(true);
        // GET /api/deals carries no money, dates or term counts yet, so each card
        // needs one detail call. Fine at this scale; move it into the list route
        // if a creator ever has many deals.
        const detailed = await Promise.all(
          mine.map(async (deal): Promise<Card> => {
            const blank = {
              ...deal,
              fee: null,
              feeAgreed: false,
              agreedAt: null as string | null,
              messages: 0,
              from: null,
              to: null,
              missing: 0,
              paidAt: deal.paid_at ?? null,
              paidAmount: deal.paid_amount != null ? Number(deal.paid_amount) : null,
            };
            try {
              const res = await fetch(`/api/deals/${deal.id}`);
              if (!res.ok) return blank;
              const j = await res.json();
              const terms: { kind: string; status: string; amount: number | null }[] = j.terms ?? [];
              // the same price the ledger shows as "Latest price": the fee in
              // the latest message that names one, with its own status — plus
              // its agreed add-ons, so an agreed "extra story RM150" on top of
              // an agreed RM800 reads RM950, not RM150
            const latest: {
              amount: number | null;
              status: string;
              total?: number | null;
              sentAt?: string | null;
            } | null = j.latestPrice ?? null;
            const dates: string[] = j.coverage?.dates ?? [];
            return {
              ...deal,
              fee: latest != null ? latest.total ?? latest.amount : null,
              feeAgreed: latest?.status === "agreed",
              // the agreed date: the message that named the current price; no
              // price message (or an empty sentAt) falls back to created_at
              // inside moneyTotals
              agreedAt: latest?.sentAt ? latest.sentAt : null,
                messages: (j.messages ?? []).length,
                from: dates[0] ?? null,
                to: dates.length ? dates[dates.length - 1] : null,
                missing: EXPECTED_KINDS.filter((k) => !terms.some((t) => t.kind === k)).length,
                paidAt: deal.paid_at ?? null,
                paidAmount: deal.paid_amount != null ? Number(deal.paid_amount) : null,
              };
            } catch {
              return blank;
            }
          })
        );
        setCards(detailed);
        setLoadingCards(false);
      })
      .catch(() => {});
  }, [reloadKey]);

  async function createCampaign() {
    const name = newName.trim();
    if (!name) return;
    setCreateError(null);
    const res = await fetch("/api/deals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      setCreateError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? t("Couldn't create it."));
      return;
    }
    setNewName("");
    setCreating(false);
    setReloadKey((k) => k + 1);
  }

  async function signOut() {
    await supabaseBrowser().auth.signOut();
    // a full navigation to the sign-in page, so no signed-in data stays on
    // screen (a plain reload would show the signed-out home instead)
    window.location.href = "/login";
  }

  const now = new Date();

  // The Money tab's selection: the preset's local range (custom carries its
  // own days), then every RM figure, list and count from the one pure
  // function in money.ts — this page only renders what it returns.
  const preset = moneyQuery.preset;
  const customFrom =
    preset === "custom" && moneyQuery.from != null ? new Date(`${moneyQuery.from}T00:00:00`) : null;
  const customTo =
    preset === "custom" && moneyQuery.to != null ? new Date(`${moneyQuery.to}T23:59:59.999`) : null;
  const range = customFrom != null || customTo != null ? { from: customFrom, to: customTo, preset } : rangeOf(preset, now);

  const totals = moneyTotals(cards.map(asMoneyCard), {
    from: range.from,
    to: range.to,
    query: moneyQuery.q,
  });
  const received = totals.received;
  const agreed = totals.agreed;
  const expectedSure = totals.expectedSure;
  const expectedMaybe = totals.expectedMaybe;
  const expectedLater = totals.expectedLater;
  const stillOpen = totals.stillNegotiating;
  const canShowReceived = cards.some((c) => c.paidAt != null);

  // the chip labels a box or the donut title carries, e.g. "Received · Dec 2026"
  const rangeLabel =
    preset === "this_month"
      ? t("{month} {year}", { month: now.toLocaleDateString(undefined, { month: "short" }), year: String(now.getFullYear()) })
      : preset === "last_month"
        ? t("{month} {year}", {
            month: new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString(undefined, { month: "short" }),
            year: String(new Date(now.getFullYear(), now.getMonth() - 1, 1).getFullYear()),
          })
        : preset === "last3"
          ? t("Last 3 months")
          : preset === "this_year"
            ? t("{year}", { year: String(now.getFullYear()) })
            : preset === "all_time"
              ? t("All time")
              : moneyQuery.from != null || moneyQuery.to != null
                ? [
                    moneyQuery.from ?? t("…"),
                    moneyQuery.to ?? t("…"),
                  ]
                    .map((d) => (d === t("…") ? d : shortDate(d)))
                    .join(" – ")
                : t("All time");
  const PRESET_LABEL: Record<MoneyPreset, string> = {
    this_month: t("This month"),
    last_month: t("Last month"),
    last3: t("Last 3 months"),
    this_year: t("This year"),
    all_time: t("All time"),
    custom: t("Custom"),
  };

  // one colour per campaign, by creation order, the same on every chart;
  // past seven, campaigns fold into a grey "Other"
  const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"];
  const colourOf = new Map(
    [...cards]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, SERIES.length)
      .map((c, i) => [c.id, SERIES[i]])
  );
  const toSlices = (list: MoneyCard[], note?: (c: MoneyCard) => string | undefined): DonutSlice[] => {
    const own = list.filter((c) => colourOf.has(c.id));
    const rest = list.filter((c) => !colourOf.has(c.id));
    const slices: DonutSlice[] = own.map((c) => ({
      key: c.id,
      label: c.client_name,
      amount: c.fee ?? 0,
      colour: colourOf.get(c.id) as string,
      note: note?.(c),
    }));
    if (rest.length > 0) {
      slices.push({
        key: "other",
        label: t("Other ({n})", { n: rest.length }),
        amount: rest.reduce((s, c) => s + (c.fee ?? 0), 0),
        colour: "#a3a3a3",
      });
    }
    return slices;
  };
  const chart =
    metric === "received"
      ? {
          title: t("Received · {range} · by campaign", { range: rangeLabel }),
          slices: toSlices(totals.receivedCards, (c) =>
            t("Paid {date}", { date: shortDate((c.paidAt ?? c.created_at) as string) })
          ),
          empty: t("Nothing marked as paid in this range. Open a campaign and tap “Mark as paid” when the brand pays."),
        }
      : metric === "agreed"
        ? {
            title: t("Agreed · {range} · by campaign", { range: rangeLabel }),
            slices: toSlices(totals.agreedCards),
            empty: t("Nothing agreed in this range."),
          }
        : {
            title: t("Expected later · by campaign"),
            slices: toSlices(totals.expectedLaterCards, (c) =>
              c.feeAgreed ? t("Agreed — not paid yet") : t("Still negotiating")
            ),
            empty: t("No fee is waiting to come in. A campaign shows here once its chat names a fee."),
          };

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-24">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-neutral-200 bg-white px-4 py-3">
        <h1 className="flex-grow text-[17px] font-bold">BriefCheck</h1>
        {signedIn === true && (
          <button onClick={signOut} className="text-[11px] text-neutral-700 underline">{t("Sign out")}</button>
        )}
        {signedIn === false && (
          <Link href="/login" className="text-[11px] font-medium text-neutral-900 underline">{t("Sign in")}</Link>
        )}
        <Link
          href="/inbox"
          className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800"
        >
          {t("Inbox")}
        </Link>
        <LangToggle />
      </header>

      {view === "apps" && (
        <>
          {signedIn === false ? (
            <p className="mt-5 rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-600">
              {t("Sign in to connect your apps.")}{" "}
              <Link href="/login" className="font-semibold underline">
                {t("Sign in")}
              </Link>
            </p>
          ) : (
            <Inbox signedIn={signedIn === true} view="apps" />
          )}
        </>
      )}

      {view === "money" && (
        <>
          <div className="mt-3">
            <input
              type="search"
              value={moneyQuery.q}
              onChange={(e) => setMoneyQueryAndHash({ ...moneyQuery, q: e.target.value })}
              placeholder={t("Search campaigns")}
              aria-label={t("Search campaigns")}
              className="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-[12px]"
            />
          </div>

          <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t("Date range")}>
            {MONEY_PRESETS.map((p) => (
              <button
                key={p}
                onClick={() =>
                  setMoneyQueryAndHash({
                    ...moneyQuery,
                    preset: p,
                    // switching to a preset drops any custom days; opening
                    // Custom again starts from this month
                    from: p === "custom" ? moneyQuery.from : null,
                    to: p === "custom" ? moneyQuery.to : null,
                  })
                }
                aria-pressed={preset === p}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  preset === p
                    ? "bg-neutral-900 text-white"
                    : "border border-neutral-200 bg-white text-neutral-700"
                }`}
              >
                {PRESET_LABEL[p]}
              </button>
            ))}
          </div>
          {preset === "custom" && (
            <div className="mt-2 flex items-center gap-2">
              <label className="flex items-center gap-1 text-[11px] text-neutral-700">
                {t("From")}
                <input
                  type="date"
                  value={moneyQuery.from ?? ""}
                  max={moneyQuery.to ?? undefined}
                  onChange={(e) =>
                    setMoneyQueryAndHash({
                      ...moneyQuery,
                      // an empty or moved-after-To day drops the other bound,
                      // so To ≥ From always holds (money.ts rejects the rest)
                      from: e.target.value === "" ? null : e.target.value <= (moneyQuery.to ?? "9999") ? e.target.value : null,
                    })
                  }
                  className="rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-[12px]"
                />
              </label>
              <label className="flex items-center gap-1 text-[11px] text-neutral-700">
                {t("To")}
                <input
                  type="date"
                  value={moneyQuery.to ?? ""}
                  min={moneyQuery.from ?? undefined}
                  onChange={(e) =>
                    setMoneyQueryAndHash({
                      ...moneyQuery,
                      to: e.target.value === "" ? null : e.target.value >= (moneyQuery.from ?? "0000") ? e.target.value : null,
                    })
                  }
                  className="rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-[12px]"
                />
              </label>
            </div>
          )}

          <section className="mt-3 grid grid-cols-3 gap-1.5">
            {(
              [
                { key: "received", label: [t("Received"), rangeLabel], value: canShowReceived ? rm(received) : "—" },
                { key: "agreed", label: [t("Agreed"), rangeLabel], value: rm(agreed) },
                { key: "expected", label: [t("Expected"), t("later")], value: rm(expectedLater) },
              ] as const
            ).map((m) => (
              <button
                key={m.key}
                onClick={() => setMetric(m.key)}
                aria-pressed={metric === m.key}
                className={`rounded-xl bg-white px-2 py-2.5 text-left ${
                  metric === m.key ? "border-2 border-neutral-900" : "border border-neutral-200"
                }`}
              >
                <span
                  className={`block text-[9px] font-semibold uppercase leading-tight tracking-wide ${
                    metric === m.key ? "text-neutral-600" : "text-neutral-600"
                  }`}
                >
                  {m.label[0]}
                  <br />
                  {m.label[1]}
                </span>
                <span
                  className={`mt-1 block font-bold leading-none tabular-nums ${
                    metric === m.key ? "text-[19px] text-neutral-900" : "text-[15px] text-neutral-700"
                  }`}
                >
                  {m.value}
                </span>
              </button>
            ))}
          </section>
          <p className="mt-1.5 text-[10px] text-neutral-600">
            {t("Tap a box to chart it by campaign.")}
            {metric === "expected" ? ` ${t("Not limited by dates")}` : ""}
          </p>

          <div className="mt-3">
            <MoneyDonut title={chart.title} slices={chart.slices} empty={chart.empty} />
          </div>
          {metric === "expected" && expectedLater > 0 && (
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <div className="rounded-xl border border-neutral-200 bg-white px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">{t("Agreed, not paid")}</p>
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-neutral-900">{rm(expectedSure)}</p>
              </div>
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">{t("Still negotiating")}</p>
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-amber-900">{rm(expectedMaybe)}</p>
              </div>
            </div>
          )}
          {metric !== "expected" && stillOpen > 0 && (
            <p className="mt-2 text-[11px] text-amber-800">
              {t(stillOpen === 1 ? "{n} campaign still negotiating — counted under Expected later." : "{n} campaigns still negotiating — counted under Expected later.", { n: stillOpen })}
            </p>
          )}
        </>
      )}

      {view === "campaigns" && (
        <>
      {demoDeal && (
        <Link
          href={`/deal/${demoDeal.id}`}
          className="mt-2.5 flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5"
        >
          <span className="flex-grow text-[13px] font-semibold text-blue-900">{t("Try the demo deal")}</span>
          <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
            {t("Sample")}
          </span>
        </Link>
      )}

      <Inbox
        signedIn={signedIn === true}
        onConnections={(n) => setConnectedCount(n)}
      />

      {signedIn === true && connectedCount === 0 && (
        <p className="mt-2 text-[11px] text-neutral-600">
          {t("Connect Instagram, WhatsApp or WeChat in Apps.")}{" "}
          <button onClick={() => go("apps")} className="font-semibold underline">
            {t("Open Apps")}
          </button>
        </p>
      )}

      <div className="mt-5 flex items-center gap-2">
        <h2 className="flex-grow text-[11px] font-bold uppercase tracking-wide text-neutral-700">
          {t("Campaigns")}{cards.length > 0 ? ` · ${cards.length}` : ""}
        </h2>
        {signedIn === false ? (
          <Link href="/login" className="rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-semibold text-white">
            {t("+ Create campaign")}
          </Link>
        ) : (
          <button
            onClick={() => {
              setCreating((v) => !v);
              setCreateError(null);
            }}
            className="rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-semibold text-white"
          >
            {t("+ Create campaign")}
          </button>
        )}
      </div>

      {creating && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            createCampaign();
          }}
        >
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t("Campaign name, e.g. Glow Serum launch")}
            aria-label={t("Campaign name")}
            className="min-w-0 flex-grow rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-[12px]"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="rounded-lg bg-neutral-900 px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-40"
          >
            {t("Create")}
          </button>
        </form>
      )}
      {createError && <p className="mt-1.5 text-[11px] text-red-700">{createError}</p>}

      <ul className="mt-2 space-y-2">
        {cards.map((c) => (
          <li key={c.id}>
            <Link href={`/deal/${c.id}`} className="block rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-grow truncate text-[14px] font-semibold">{c.client_name}</span>
                {c.fee != null && (
                  <span className="shrink-0 text-[14px] font-bold tabular-nums">{rm(c.fee)}</span>
                )}
                {c.paidAt != null ? (
                  <span className="shrink-0 rounded bg-green-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-green-800">
                    {t("Paid {amount}", { amount: rm(c.paidAmount ?? c.fee ?? 0) })}
                  </span>
                ) : (
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                      c.feeAgreed ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {c.feeAgreed ? t("Agreed") : t("Open")}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-neutral-700">
                <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                  {c.app_source}
                </span>
                <span className="flex-grow truncate">
                  {t("{n} messages", { n: c.messages })}
                  {c.from && c.to ? ` · ${shortDate(c.from)} – ${shortDate(c.to)}` : ""}
                </span>
                {(c.openAlerts ?? 0) > 0 && (
                  <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-red-700">
                    {t(c.openAlerts === 1 ? "{n} open ask" : "{n} open asks", { n: c.openAlerts ?? 0 })}
                  </span>
                )}
                {c.missing > 0 && (
                  <span className="shrink-0 font-semibold text-amber-700">{t("{n} gaps", { n: c.missing })}</span>
                )}
              </div>
            </Link>
          </li>
        ))}
        {cards.length === 0 && !loadingCards && (
          <li className="rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-600">
            {t("No campaigns yet. Tap “+ Create campaign”, or say yes to a chat in your Inbox.")}
          </li>
        )}
      </ul>
        </>
      )}

      <nav
        aria-label={t("Pages")}
        className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-md border-t border-neutral-200 bg-white pb-[env(safe-area-inset-bottom)]"
      >
        {(
          [
            { key: "campaigns", label: "Campaigns", icon: "M4 6h16M4 12h16M4 18h10" },
            { key: "apps", label: "Apps", icon: "M12 3h8v6h-8M4 15h8v6H4M4 3h8v8H4M12 13h8v8h-8" },
            { key: "money", label: "Money", icon: "M12 3a9 9 0 1 0 9 9h-9z M14 3.2A9 9 0 0 1 20.8 10H14z" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            onClick={() => go(tab.key)}
            aria-current={view === tab.key ? "page" : undefined}
            className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${
              view === tab.key ? "text-neutral-900" : "text-neutral-600"
            }`}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d={tab.icon} />
            </svg>
            {t(tab.label)}
          </button>
        ))}
      </nav>
    </main>
  );
}
