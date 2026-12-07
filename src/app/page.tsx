"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Inbox from "./components/Inbox";
import Tutorial, { markTourSeen, shouldAutoOpenTour } from "./components/Tutorial";
import MoneyDonut, { type DonutSlice } from "./components/MoneyDonut";
import {
  moneyTotals,
  donutAmounts,
  formatRM,
  parseMoneyHash,
  rangeOf,
  MONEY_PRESETS,
  type MoneyCard,
  type MoneyPreset,
  type MoneyQuery,
} from "@/lib/money";
import { LangToggle, useLang } from "@/lib/i18n";
import { SAMPLE_CREATOR, samplesToAdd } from "@/lib/sampleCampaigns";
import {
  activeFilterCount,
  filterCampaigns,
  CAMPAIGN_STATUSES,
  CAMPAIGN_TIMES,
  DEFAULT_CAMPAIGN_FILTER,
  type CampaignFilter,
  type CampaignSort,
  type CampaignStatus,
  type CampaignTime,
  shownApp,
} from "@/lib/campaignFilter";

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
  /** the badge: "screenshots" when every message came from screenshots */
  shownApp: string;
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

export default function Home() {
  const { t, lang, date: shortDate } = useLang();
  const [cards, setCards] = useState<Card[]>([]);
  // the campaigns list has loaded (also when she has none) — the tour waits for it
  const [dealsLoaded, setDealsLoaded] = useState(false);
  const [samplesBusy, setSamplesBusy] = useState(false);
  const [samplesNote, setSamplesNote] = useState<{ ok: boolean; text: string } | null>(null);
  // "How BriefCheck works": opens once for a new account, and from Get started
  const [tourOpen, setTourOpen] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [loadingCards, setLoadingCards] = useState(false);
  // three pages behind the bottom bar; the hash keeps the page on reload/back
  const [view, setView] = useState<"campaigns" | "apps" | "money">("campaigns");
  const [metric, setMetric] = useState<"received" | "agreed" | "expected">("agreed");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // the Money tab's range, kept in the #money hash so a reload or a
  // shared link holds the same view (bad values fall back to This month)
  const [moneyQuery, setMoneyQuery] = useState<MoneyQuery>(() => parseMoneyHash("#"));
  // how many apps are connected — the Campaigns view's "connect in Apps" hint
  // shows while it is 0 (the Inbox block reports it as it loads)
  const [connectedCount, setConnectedCount] = useState<number | null>(null);
  // the Campaigns list's search + filters; kept for this browser tab so
  // opening a campaign and coming back keeps the same list
  const [filter, setFilterState] = useState<CampaignFilter>(DEFAULT_CAMPAIGN_FILTER);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("bc:campaignFilter");
      if (saved) {
        const f = { ...DEFAULT_CAMPAIGN_FILTER, ...(JSON.parse(saved) as Partial<CampaignFilter>) };
        setFilterState(f);
        if (f.q.trim() !== "") setSearchOpen(true);
        if (activeFilterCount({ ...f, q: "" }) > 0) setFiltersOpen(true);
      }
    } catch {
      /* private mode or bad JSON: start clean */
    }
  }, []);
  const setFilter = useCallback((next: CampaignFilter) => {
    setFilterState(next);
    try {
      sessionStorage.setItem("bc:campaignFilter", JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, []);
  const setMoneyQueryAndHash = useCallback((next: MoneyQuery) => {
    setMoneyQuery(next);
    const params = new URLSearchParams();
    params.set("range", next.preset);
    if (next.preset === "custom") {
      if (next.from != null) params.set("from", next.from);
      if (next.to != null) params.set("to", next.to);
    }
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
      // an old link's ?q= search is ignored: Money has no search
      setMoneyQuery({ ...parseMoneyHash(hash), q: "" });
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const connectReturn =
      params.get("connected") != null || params.get("connect_error") != null || params.get("connect_failed") != null;
    if (hash === "#apps" || connectReturn) setView("apps");
  }, []);

  // the tab also follows a hash change on an open page (a link to /#apps, the
  // browser's Back); go() writes the hash with replaceState, which fires no
  // hashchange, so this never loops
  useEffect(() => {
    function onHashChange() {
      const hash = window.location.hash;
      if (hash === "#money" || hash.startsWith("#money?")) {
        setView("money");
        setMoneyQuery({ ...parseMoneyHash(hash), q: "" });
      } else {
        setView(hash === "#apps" ? "apps" : "campaigns");
      }
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Sample campaigns for anyone trying BriefCheck (judges included): each
  // made-up chat goes through the normal import route, so the AI reads it and
  // every feature has content. Only the ones the account lacks are added.
  async function addSamples() {
    const todo = samplesToAdd(cards.map((c) => c.client_name));
    if (todo.length === 0) return;
    setSamplesBusy(true);
    setSamplesNote(null);
    let added = 0;
    try {
      for (const s of todo) {
        setSamplesNote({ ok: true, text: t("Adding sample campaign {n} of {total}…", { n: added + 1, total: todo.length }) });
        const res = await fetch("/api/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientName: s.name, appSource: "whatsapp", creatorName: SAMPLE_CREATOR, chatText: s.chat }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          setSamplesNote({ ok: false, text: d.error ? t(d.error) : t("Request failed ({n})", { n: res.status }) });
          return;
        }
        added += 1;
      }
      setSamplesNote({ ok: true, text: t("{n} sample campaigns added. Open them from the Campaigns tab.", { n: added }) });
    } catch {
      setSamplesNote({ ok: false, text: t("Couldn't add the sample campaigns. Try again.") });
    } finally {
      setSamplesBusy(false);
      if (added > 0) setReloadKey((k) => k + 1);
    }
  }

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
        // the demo deal is not shown any more: only her own campaigns
        const mine = all.filter((x) => !x.is_demo);
        if (mine.length === 0) {
          setCards([]);
          setDealsLoaded(true);
          return;
        }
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
              shownApp: deal.app_source,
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
                shownApp: shownApp(deal.app_source, ((j.messages ?? []) as { source?: string | null }[]).map((m) => m.source)),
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
        setDealsLoaded(true);
      })
      .catch(() => {});
  }, [reloadKey]);

  // her user id, for "has this account seen the tour" (kept in this browser)
  useEffect(() => {
    if (signedIn !== true) return;
    supabaseBrowser()
      .auth.getSession()
      .then(({ data }) => setUserId(data.session?.user.id ?? null))
      .catch(() => {});
  }, [signedIn]);

  // a new account (no campaigns, nothing connected) gets the tour once
  const autoTourChecked = useRef(false);
  useEffect(() => {
    if (autoTourChecked.current || signedIn !== true || !dealsLoaded || connectedCount === null || userId === null) return;
    autoTourChecked.current = true;
    if (shouldAutoOpenTour(userId, cards.length, connectedCount)) setTourOpen(true);
  }, [signedIn, dealsLoaded, connectedCount, userId, cards.length]);

  function closeTour() {
    markTourSeen(userId);
    setTourOpen(false);
  }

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

  // the Campaigns list after search, filters and sort
  const visibleCards = filterCampaigns(cards, filter, now);
  const filtersOn = activeFilterCount(filter);
  // filters only (not the search text), for the filter button's badge
  const filterChipsOn = activeFilterCount({ ...filter, q: "" });
  const searching = filter.q.trim() !== "";
  const TIME_LABEL: Record<CampaignTime, string> = {
    all_time: t("All time"),
    this_month: t("This month"),
    last_month: t("Last month"),
    last3: t("Last 3 months"),
    this_year: t("This year"),
  };
  const STATUS_LABEL: Record<CampaignStatus, string> = {
    all: t("All"),
    open: t("Open"),
    agreed: t("Agreed"),
    paid: t("Paid"),
    attention: t("Needs attention"),
  };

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
      ? t("{month} {year}", { month: now.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-MY", { month: "short" }), year: String(now.getFullYear()) })
      : preset === "last_month"
        ? t("{month} {year}", {
            month: new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-MY", { month: "short" }),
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
  // the donut slices come from donutAmounts, the same maths as the metric
  // boxes — a paid campaign's slice follows the stored paid amount
  const toSlices = (
    list: MoneyCard[],
    metric: "received" | "agreed" | "expected",
    note?: (c: MoneyCard) => string | undefined
  ): DonutSlice[] => {
    const amounts = new Map(donutAmounts(list, metric).map((x) => [x.id, x.amount]));
    const own = list.filter((c) => colourOf.has(c.id));
    const rest = list.filter((c) => !colourOf.has(c.id));
    const slices: DonutSlice[] = own.map((c) => ({
      key: c.id,
      label: c.client_name,
      amount: amounts.get(c.id) ?? 0,
      colour: colourOf.get(c.id) as string,
      note: note?.(c),
    }));
    if (rest.length > 0) {
      slices.push({
        key: "other",
        label: t("Other ({n})", { n: rest.length }),
        amount: donutAmounts(rest, metric).reduce((s, x) => s + x.amount, 0),
        colour: "#a3a3a3",
      });
    }
    return slices;
  };
  const chart =
    metric === "received"
      ? {
          title: t("Received · {range} · by campaign", { range: rangeLabel }),
          slices: toSlices(totals.receivedCards, "received", (c) =>
            t("Paid {date}", { date: shortDate((c.paidAt ?? c.created_at) as string) })
          ),
          empty: t("Nothing marked as paid in this range. Open a campaign and tap “Mark as paid” when the brand pays."),
        }
      : metric === "agreed"
        ? {
            title: t("Agreed · {range} · by campaign", { range: rangeLabel }),
            slices: toSlices(totals.agreedCards, "agreed"),
            empty: t("Nothing agreed in this range."),
          }
        : {
            title: t("Expected later · by campaign"),
            slices: toSlices(totals.expectedLaterCards, "expected", (c) =>
              c.feeAgreed ? t("Agreed — not paid yet") : t("Still negotiating")
            ),
            empty: t("No fee is waiting to come in. A campaign shows here once its chat names a fee."),
          };

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-24">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-neutral-200 bg-white px-4 py-1.5">
        <h1 className="flex-grow text-[17px] font-bold">BriefCheck</h1>
        {signedIn === true && (
          <button
            onClick={signOut}
            className="-my-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[11px] text-neutral-700 underline"
          >
            {t("Sign out")}
          </button>
        )}
        {signedIn === false && (
          <Link
            href="/login"
            className="-my-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[11px] font-medium text-neutral-900 underline"
          >
            {t("Sign in")}
          </Link>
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
            <>
              <button
                onClick={() => setTourOpen(true)}
                className="mt-4 flex w-full items-center gap-3 rounded-xl border border-neutral-200 bg-white px-3 py-3 text-left"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </span>
                <span className="min-w-0 flex-grow">
                  <span className="block text-[14px] font-semibold">{t("How BriefCheck works")}</span>
                  <span className="block text-[12px] text-neutral-600">{t("5 quick steps: connect, say yes, check the terms, catch new asks, get paid")}</span>
                </span>
                <span className="shrink-0 text-[12px] font-semibold underline">{t("Start the tour")}</span>
              </button>
              <div className="mt-3 rounded-xl border border-neutral-200 bg-white px-3 py-3">
                <p className="text-[14px] font-semibold">{t("Try it with sample campaigns")}</p>
                <p className="mt-0.5 text-[12px] leading-snug text-neutral-600">
                  {t("Adds 3 made-up campaigns, labelled (sample), to your account: a price that changed, a deal to mark as paid, and a chat with gaps. Edit or delete them like your own.")}
                </p>
                {dealsLoaded && samplesToAdd(cards.map((c) => c.client_name)).length === 0 ? (
                  <p className="mt-2 text-[12px] font-medium text-green-700">{t("The sample campaigns are in your account.")}</p>
                ) : (
                  <button
                    onClick={addSamples}
                    disabled={samplesBusy || !dealsLoaded}
                    className="mt-2 inline-flex min-h-11 items-center rounded-lg bg-neutral-900 px-3 text-[12px] font-semibold text-white disabled:opacity-50"
                  >
                    {samplesBusy ? t("Adding…") : t("Add sample campaigns")}
                  </button>
                )}
                {samplesNote && (
                  <p role="status" className={`mt-2 text-[12px] leading-snug ${samplesNote.ok ? "text-neutral-700" : "text-red-700"}`}>
                    {samplesNote.text}
                  </p>
                )}
              </div>
              <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] leading-snug text-amber-900">
                {t("Right now, Instagram and WhatsApp Business connect only for invited accounts. Anyone can paste a chat, upload a WhatsApp export or add chat screenshots to a campaign.")}
              </p>
              <Inbox signedIn={signedIn === true} view="apps" onConnections={(n) => setConnectedCount(n)} />
              <p className="mt-4 text-center text-[12px] text-neutral-600">
                <Link href="/import" className="font-semibold text-neutral-900 underline">
                  {t("No app to connect? Paste a chat or upload a WhatsApp export.")}
                </Link>
              </p>
            </>
          )}
        </>
      )}

      {view === "money" && (
        <>
          <div className="mt-3 flex flex-wrap gap-1" role="group" aria-label={t("Date range")}>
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
                { key: "received", label: [t("Received"), rangeLabel], value: canShowReceived ? formatRM(received) : "—" },
                { key: "agreed", label: [t("Agreed"), rangeLabel], value: formatRM(agreed) },
                { key: "expected", label: [t("Expected"), t("later")], value: formatRM(expectedLater) },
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
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-neutral-900">{formatRM(expectedSure)}</p>
              </div>
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">{t("Still negotiating")}</p>
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-amber-900">{formatRM(expectedMaybe)}</p>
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

      <Inbox
        signedIn={signedIn === true}
        onConnections={(n) => setConnectedCount(n)}
      />

      {signedIn === true && connectedCount === 0 && (
        <p className="mt-2 text-[11px] text-neutral-600">
          {t("Connect Instagram, WhatsApp or WeChat to start.")}{" "}
          <button onClick={() => go("apps")} className="font-semibold underline">
            {t("Get started")}
          </button>
        </p>
      )}

      <div className="mt-5 flex items-center gap-2">
        <h2 className="flex-grow text-[11px] font-bold uppercase tracking-wide text-neutral-700">
          {t("Campaigns")}
          {cards.length > 0 ? (filtersOn > 0 ? ` · ${visibleCards.length}/${cards.length}` : ` · ${cards.length}`) : ""}
        </h2>
        {cards.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              aria-label={t("Search")}
              aria-expanded={searchOpen}
              title={t("Search")}
              className={`relative flex h-11 w-11 items-center justify-center rounded-lg border ${
                searchOpen || searching ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-300 bg-white text-neutral-800"
              }`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              {searching && !searchOpen && (
                <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-white bg-amber-500" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-label={t("Filter campaigns")}
              aria-expanded={filtersOpen}
              title={t("Filter campaigns")}
              className={`relative flex h-11 w-11 items-center justify-center rounded-lg border ${
                filtersOpen || filterChipsOn > 0 ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-300 bg-white text-neutral-800"
              }`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 5h18l-7 8.5V19l-4 2v-7.5z" />
              </svg>
              {filterChipsOn > 0 && !filtersOpen && (
                <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white">
                  {filterChipsOn}
                </span>
              )}
            </button>
          </>
        )}
        {signedIn === false ? (
          <Link href="/login" className="inline-flex min-h-11 items-center rounded-lg bg-neutral-900 px-3 text-[11px] font-semibold text-white">
            {t("+ Create campaign")}
          </Link>
        ) : (
          <button
            onClick={() => {
              setCreating((v) => !v);
              setCreateError(null);
            }}
            className="inline-flex min-h-11 items-center rounded-lg bg-neutral-900 px-3 text-[11px] font-semibold text-white"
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

      {searchOpen && cards.length > 0 && (
        <div className="mt-2">
          <div className="relative">
            <svg
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              autoFocus
              value={filter.q}
              onChange={(e) => setFilter({ ...filter, q: e.target.value })}
              placeholder={t("Search by campaign name or app")}
              aria-label={t("Search campaigns")}
              className="w-full rounded-lg border border-neutral-300 bg-white py-2 pl-8 pr-2.5 text-[12px]"
              onKeyDown={(e) => {
                if (e.key === "Escape") setSearchOpen(false);
              }}
            />
          </div>
        </div>
      )}

      {filtersOpen && cards.length > 0 && (
        <div className="mt-2 rounded-xl border border-neutral-200 bg-white p-2.5 pt-0.5">
          <FilterRow label={t("Time")}>
            {CAMPAIGN_TIMES.map((v) => (
              <Chip key={v} on={filter.time === v} onClick={() => setFilter({ ...filter, time: v })}>
                {TIME_LABEL[v]}
              </Chip>
            ))}
          </FilterRow>
          <FilterRow label={t("Status")}>
            {CAMPAIGN_STATUSES.map((v) => (
              <Chip key={v} on={filter.status === v} onClick={() => setFilter({ ...filter, status: v })}>
                {STATUS_LABEL[v]}
              </Chip>
            ))}
          </FilterRow>
          <FilterRow label={t("App")}>
            <Chip on={filter.app === "all"} onClick={() => setFilter({ ...filter, app: "all" })}>
              {t("All")}
            </Chip>
            {FILTER_APPS.map((a) => (
              <Chip key={a.value} on={filter.app === a.value} onClick={() => setFilter({ ...filter, app: a.value })}>
                {a.value === "other" ? t(a.label) : a.label}
              </Chip>
            ))}
          </FilterRow>

          <div className="mt-2.5 flex items-center gap-2 border-t border-neutral-100 pt-2 text-[11px] text-neutral-700">
            <label className="flex items-center gap-1.5">
              {t("Sort")}
              <select
                value={filter.sort}
                onChange={(e) => setFilter({ ...filter, sort: e.target.value as CampaignSort })}
                className="rounded-md border border-neutral-300 bg-white px-1.5 py-1 text-[11px]"
              >
                <option value="recent">{t("Latest message")}</option>
                <option value="newest">{t("Recently added")}</option>
                <option value="fee">{t("Highest fee")}</option>
              </select>
            </label>
            <span className="flex-grow text-right">
              {t("{shown} of {total}", { shown: visibleCards.length, total: cards.length })}
            </span>
            {filterChipsOn > 0 && (
              <button
                type="button"
                onClick={() => setFilter({ ...DEFAULT_CAMPAIGN_FILTER, q: filter.q, sort: filter.sort })}
                className="font-semibold underline"
              >
                {t("Clear filters")}
              </button>
            )}
          </div>
        </div>
      )}

      {filtersOn > 0 && !filtersOpen && !searchOpen && (
        <p className="mt-1.5 text-[11px] text-neutral-600">
          {t("{shown} of {total}", { shown: visibleCards.length, total: cards.length })} ·{" "}
          <button type="button" onClick={() => setFilter({ ...DEFAULT_CAMPAIGN_FILTER, sort: filter.sort })} className="font-semibold underline">
            {t("Clear search and filters")}
          </button>
        </p>
      )}

      <ul className="mt-2 space-y-2">
        {visibleCards.map((c) => (
          <li key={c.id}>
            <Link href={`/deal/${c.id}`} className="block rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-grow truncate text-[14px] font-semibold">{c.client_name}</span>
                {c.fee != null && (
                  <span className="shrink-0 text-[14px] font-bold tabular-nums">{formatRM(c.fee)}</span>
                )}
                {c.paidAt != null ? (
                  <span className="shrink-0 rounded bg-green-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-green-800">
                    {t("Paid {amount}", { amount: formatRM(c.paidAmount ?? c.fee ?? 0) })}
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
                  {c.shownApp === "screenshots" ? t("Screenshots") : c.app_source}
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
        {cards.length > 0 && visibleCards.length === 0 && (
          <li className="rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-600">
            {t("No campaigns match.")}{" "}
            <button
              type="button"
              onClick={() => setFilter({ ...DEFAULT_CAMPAIGN_FILTER, sort: filter.sort })}
              className="font-semibold underline"
            >
              {t("Clear search and filters")}
            </button>
          </li>
        )}
        {cards.length === 0 && !loadingCards && (
          <li className="rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-600">
            {t("No campaigns yet. Tap “+ Create campaign”, or say yes to a chat in your Inbox.")}
          </li>
        )}
      </ul>
        </>
      )}

      <Tutorial open={tourOpen} onClose={closeTour} onConnect={() => go("apps")} />

      <nav
        aria-label={t("Pages")}
        className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-md border-t border-neutral-200 bg-white pb-[env(safe-area-inset-bottom)]"
      >
        {(
          [
            { key: "campaigns", label: "Campaigns", icon: "M4 6h16M4 12h16M4 18h10" },
            { key: "apps", label: "Get started", icon: "M5 21V4h10l1 2h4v9h-7l-1-2H5" },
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

/** The app filter's chips: the three apps by their stored app_source, and
 *  "other" for paste, screenshots and Xiaohongshu (see campaignFilter). */
const FILTER_APPS = [
  { value: "instagram", label: "Instagram" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "wechat", label: "WeChat" },
  { value: "other", label: "Other" },
] as const;

function FilterRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-2 flex items-start gap-2">
      <span className="w-12 shrink-0 pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
        on ? "bg-neutral-900 text-white" : "border border-neutral-200 bg-white text-neutral-700"
      }`}
    >
      {children}
    </button>
  );
}
