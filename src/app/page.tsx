"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Inbox from "./components/Inbox";
import MoneyDonut, { type DonutSlice } from "./components/MoneyDonut";

type Deal = {
  id: string;
  client_name: string;
  app_source: string;
  created_at: string;
  is_demo: boolean;
  paid_at?: string | null;
  openAlerts?: number;
};

/** A deal plus the few figures the card shows. */
type Card = Deal & {
  fee: number | null;
  feeAgreed: boolean;
  messages: number;
  from: string | null;
  to: string | null;
  missing: number;
  /** When the brand paid ("Mark as paid" on the ledger); null = not paid yet. */
  paidAt: string | null;
};

/** The term kinds a complete deal covers; what is absent is what costs creators. */
const EXPECTED_KINDS = ["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date"];

function rm(n: number) {
  return "RM" + (Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2));
}

function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export default function Home() {
  const [cards, setCards] = useState<Card[]>([]);
  const [demoDeal, setDemoDeal] = useState<Deal | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [loadingCards, setLoadingCards] = useState(false);
  // two pages behind the bottom bar; the hash keeps the page on reload/back
  const [view, setView] = useState<"campaigns" | "money">("campaigns");
  const [metric, setMetric] = useState<"received" | "agreed" | "expected">("agreed");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    if (window.location.hash === "#money") setView("money");
  }, []);
  function go(next: "campaigns" | "money") {
    setView(next);
    window.history.replaceState(null, "", next === "money" ? "#money" : window.location.pathname);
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
            const blank = { ...deal, fee: null, feeAgreed: false, messages: 0, from: null, to: null, missing: 0, paidAt: deal.paid_at ?? null };
            try {
              const res = await fetch(`/api/deals/${deal.id}`);
              if (!res.ok) return blank;
              const j = await res.json();
              const terms: { kind: string; status: string; amount: number | null }[] = j.terms ?? [];
              // the same price the ledger shows as "Latest price": the fee in
              // the latest message that names one, with its own status
              const latest: { amount: number | null; status: string } | null = j.latestPrice ?? null;
              const dates: string[] = j.coverage?.dates ?? [];
              return {
                ...deal,
                fee: latest?.amount != null ? Number(latest.amount) : null,
                feeAgreed: latest?.status === "agreed",
                messages: (j.messages ?? []).length,
                from: dates[0] ?? null,
                to: dates.length ? dates[dates.length - 1] : null,
                missing: EXPECTED_KINDS.filter((k) => !terms.some((t) => t.kind === k)).length,
                paidAt: deal.paid_at ?? null,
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
      setCreateError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't create it.");
      return;
    }
    setNewName("");
    setCreating(false);
    setReloadKey((k) => k + 1);
  }

  async function signOut() {
    await supabaseBrowser().auth.signOut();
    window.location.reload();
  }

  const now = new Date();
  const sameMonth = (iso: string, ref: Date) => {
    const d = new Date(iso);
    return d.getMonth() === ref.getMonth() && d.getFullYear() === ref.getFullYear();
  };
  const lastMonthRef = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const thisMonth = cards.filter((c) => sameMonth(c.created_at, now));
  // Agreed, not banked: her deals pay weeks after posting, so this never claims
  // to be money received.
  const agreedThisMonth = thisMonth
    .filter((c) => c.feeAgreed && c.fee != null)
    .reduce((s, acc) => s + (acc.fee ?? 0), 0);

  // Paid last month. No payment record exists yet, so paidAt is always null and
  // this stays unknown instead of showing a number that would be a guess.
  const paidCards = cards.filter((c) => c.paidAt != null);
  const receivedLastMonth = paidCards
    .filter((c) => sameMonth(c.paidAt as string, lastMonthRef) && c.fee != null)
    .reduce((s, acc) => s + (acc.fee ?? 0), 0);
  const canShowReceived = paidCards.length > 0;

  // Money that may still come in: agreed but not paid (sure), plus fees
  // still being negotiated (maybe). Paid campaigns are out.
  const expectedLaterCards = cards.filter((c) => c.fee != null && c.paidAt == null);
  const expectedSure = expectedLaterCards.filter((c) => c.feeAgreed).reduce((s, acc) => s + (acc.fee ?? 0), 0);
  const expectedMaybe = expectedLaterCards.filter((c) => !c.feeAgreed).reduce((s, acc) => s + (acc.fee ?? 0), 0);
  const expectedLater = expectedSure + expectedMaybe;

  const stillOpen = cards.filter((c) => !c.feeAgreed).length;
  const agreedThisMonthCards = thisMonth.filter((c) => c.feeAgreed && c.fee != null);

  // one colour per campaign, by creation order, the same on every chart;
  // past seven, campaigns fold into a grey "Other"
  const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"];
  const colourOf = new Map(
    [...cards]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, SERIES.length)
      .map((c, i) => [c.id, SERIES[i]])
  );
  const toSlices = (list: Card[], note?: (c: Card) => string | undefined): DonutSlice[] => {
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
        label: `Other (${rest.length})`,
        amount: rest.reduce((s, c) => s + (c.fee ?? 0), 0),
        colour: "#a3a3a3",
      });
    }
    return slices;
  };
  const receivedLastMonthCards = paidCards.filter((c) => sameMonth(c.paidAt as string, lastMonthRef) && c.fee != null);
  const chart =
    metric === "received"
      ? {
          title: `Received in ${lastMonthRef.toLocaleDateString(undefined, { month: "long" })} · by campaign`,
          slices: toSlices(receivedLastMonthCards, (c) => `Paid ${shortDate(c.paidAt as string)}`),
          empty: "Nothing marked as paid last month. Open a campaign and tap “Mark as paid” when the brand pays.",
        }
      : metric === "agreed"
        ? {
            title: "Agreed this month · by campaign",
            slices: toSlices(agreedThisMonthCards),
            empty: "Nothing agreed yet this month.",
          }
        : {
            title: "Expected later · by campaign",
            slices: toSlices(expectedLaterCards, (c) => (c.feeAgreed ? "Agreed — not paid yet" : "Still negotiating")),
            empty: "No fee is waiting to come in. A campaign shows here once its chat names a fee.",
          };

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-24">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-neutral-200 bg-white px-4 py-3">
        <h1 className="flex-grow text-[17px] font-bold">BriefCheck</h1>
        {signedIn === true && (
          <button onClick={signOut} className="text-[11px] text-neutral-700 underline">Sign out</button>
        )}
        {signedIn === false && (
          <Link href="/login" className="text-[11px] font-medium text-neutral-900 underline">Sign in</Link>
        )}
        <Link
          href="/inbox"
          className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800"
        >
          Inbox
        </Link>
      </header>

      {view === "money" && (
        <>
          <section className="mt-3 grid grid-cols-3 gap-1.5">
            {(
              [
                { key: "received", label: ["Received", "last month"], value: canShowReceived ? rm(receivedLastMonth) : "—" },
                { key: "agreed", label: ["Agreed", "this month"], value: rm(agreedThisMonth) },
                { key: "expected", label: ["Expected", "later"], value: rm(expectedLater) },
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
          <p className="mt-1.5 text-[10px] text-neutral-600">Tap a box to chart it by campaign.</p>

          <div className="mt-3">
            <MoneyDonut title={chart.title} slices={chart.slices} empty={chart.empty} />
          </div>
          {metric === "expected" && expectedLater > 0 && (
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <div className="rounded-xl border border-neutral-200 bg-white px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">Agreed, not paid</p>
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-neutral-900">{rm(expectedSure)}</p>
              </div>
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">Still negotiating</p>
                <p className="mt-0.5 text-[15px] font-bold tabular-nums text-amber-900">{rm(expectedMaybe)}</p>
              </div>
            </div>
          )}
          {metric !== "expected" && stillOpen > 0 && (
            <p className="mt-2 text-[11px] text-amber-800">
              {stillOpen} campaign{stillOpen === 1 ? "" : "s"} still negotiating — counted under Expected later.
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
          <span className="flex-grow text-[13px] font-semibold text-blue-900">Try the demo deal</span>
          <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
            Sample
          </span>
        </Link>
      )}

      <Inbox signedIn={signedIn === true} />

      <div className="mt-5 flex items-center gap-2">
        <h2 className="flex-grow text-[11px] font-bold uppercase tracking-wide text-neutral-700">
          Campaigns{cards.length > 0 ? ` · ${cards.length}` : ""}
        </h2>
        {signedIn === false ? (
          <Link href="/login" className="rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-semibold text-white">
            + Create campaign
          </Link>
        ) : (
          <button
            onClick={() => {
              setCreating((v) => !v);
              setCreateError(null);
            }}
            className="rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-semibold text-white"
          >
            + Create campaign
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
            placeholder="Campaign name, e.g. Glow Serum launch"
            aria-label="Campaign name"
            className="min-w-0 flex-grow rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-[12px]"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="rounded-lg bg-neutral-900 px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-40"
          >
            Create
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
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                    c.feeAgreed ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {c.feeAgreed ? "Agreed" : "Open"}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-neutral-700">
                <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                  {c.app_source}
                </span>
                <span className="flex-grow truncate">
                  {c.messages} messages
                  {c.from && c.to ? ` · ${shortDate(c.from)} – ${shortDate(c.to)}` : ""}
                </span>
                {(c.openAlerts ?? 0) > 0 && (
                  <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-red-700">
                    {c.openAlerts} open ask{c.openAlerts === 1 ? "" : "s"}
                  </span>
                )}
                {c.missing > 0 && (
                  <span className="shrink-0 font-semibold text-amber-700">{c.missing} gaps</span>
                )}
              </div>
            </Link>
          </li>
        ))}
        {cards.length === 0 && !loadingCards && (
          <li className="rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-600">
            No campaigns yet. Tap “+ Create campaign”, or say yes to a chat in your Inbox.
          </li>
        )}
      </ul>
        </>
      )}

      <nav
        aria-label="Pages"
        className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-md border-t border-neutral-200 bg-white pb-[env(safe-area-inset-bottom)]"
      >
        {(
          [
            { key: "campaigns", label: "Campaigns", icon: "M4 6h16M4 12h16M4 18h10" },
            { key: "money", label: "Money", icon: "M12 3a9 9 0 1 0 9 9h-9z M14 3.2A9 9 0 0 1 20.8 10H14z" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => go(t.key)}
            aria-current={view === t.key ? "page" : undefined}
            className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${
              view === t.key ? "text-neutral-900" : "text-neutral-600"
            }`}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d={t.icon} />
            </svg>
            {t.label}
          </button>
        ))}
      </nav>
    </main>
  );
}
