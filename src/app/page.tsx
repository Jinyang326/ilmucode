"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Inbox from "./components/Inbox";

type Deal = { id: string; client_name: string; app_source: string; created_at: string; is_demo: boolean; openAlerts?: number };

/** A deal plus the few figures the card shows. */
type Card = Deal & {
  fee: number | null;
  feeAgreed: boolean;
  messages: number;
  from: string | null;
  to: string | null;
  missing: number;
  /**
   * When the creator was actually paid. The schema has no payment record yet,
   * so this is always null and "received last month" shows as unknown rather
   * than guessing. Fill it from the API once payment tracking exists.
   */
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
            const blank = { ...deal, fee: null, feeAgreed: false, messages: 0, from: null, to: null, missing: 0, paidAt: null };
            try {
              const res = await fetch(`/api/deals/${deal.id}`);
              if (!res.ok) return blank;
              const j = await res.json();
              const terms: { kind: string; status: string; amount: number | null }[] = j.terms ?? [];
              const agreedFee = terms.find((t) => t.kind === "fee" && t.status === "agreed");
              const anyFee = agreedFee ?? terms.find((t) => t.kind === "fee");
              const dates: string[] = j.coverage?.dates ?? [];
              return {
                ...deal,
                fee: anyFee?.amount != null ? Number(anyFee.amount) : null,
                feeAgreed: Boolean(agreedFee),
                messages: (j.messages ?? []).length,
                from: dates[0] ?? null,
                to: dates.length ? dates[dates.length - 1] : null,
                missing: EXPECTED_KINDS.filter((k) => !terms.some((t) => t.kind === k)).length,
                paidAt: null,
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
  }, []);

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

  // Agreed and still unpaid — what is coming, whenever the brand pays.
  const expectedLater = cards
    .filter((c) => c.feeAgreed && c.fee != null && c.paidAt == null)
    .reduce((s, acc) => s + (acc.fee ?? 0), 0);

  const stillOpen = cards.filter((c) => !c.feeAgreed).length;
  const agreedThisMonthCards = thisMonth.filter((c) => c.feeAgreed && c.fee != null);

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-16">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-neutral-200 bg-white px-4 py-3">
        <h1 className="flex-grow text-[17px] font-bold">BriefCheck</h1>
        {signedIn === true && (
          <button onClick={signOut} className="text-[11px] text-neutral-500 underline">Sign out</button>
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

      <section className="mt-3 grid grid-cols-3 gap-1.5">
        <div className="rounded-xl border border-neutral-200 bg-white px-2 py-2.5">
          <p className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-neutral-400">
            Received<br />last month
          </p>
          <p className="mt-1 text-[15px] font-bold leading-none tabular-nums text-neutral-400">
            {canShowReceived ? rm(receivedLastMonth) : "—"}
          </p>
        </div>

        <div className="rounded-xl border-2 border-neutral-900 bg-white px-2 py-2.5">
          <p className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-neutral-600">
            Agreed<br />this month
          </p>
          <p className="mt-1 text-[19px] font-bold leading-none tabular-nums">{rm(agreedThisMonth)}</p>
        </div>

        <div className="rounded-xl border border-neutral-200 bg-white px-2 py-2.5">
          <p className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-neutral-400">
            Expected<br />later
          </p>
          <p className="mt-1 text-[15px] font-bold leading-none tabular-nums text-neutral-600">{rm(expectedLater)}</p>
        </div>
      </section>

      {cards.length === 0 ? (
        <p className="mt-2 text-[11px] leading-snug text-neutral-500">No contract? Your chat IS the contract.</p>
      ) : (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-neutral-500">Details</summary>
          <div className="mt-1.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-[11px] leading-relaxed text-neutral-600">
            {agreedThisMonthCards.length > 0 ? (
              <ul>
                {agreedThisMonthCards.map((c) => (
                  <li key={c.id} className="flex gap-2">
                    <span className="flex-grow truncate">{c.client_name}</span>
                    <span className="shrink-0 font-semibold tabular-nums text-neutral-900">{rm(c.fee ?? 0)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Nothing agreed yet this month.</p>
            )}
            {stillOpen > 0 && (
              <p className="mt-1.5 text-amber-700">{stillOpen} campaign{stillOpen === 1 ? "" : "s"} still negotiating — not counted.</p>
            )}
            {!canShowReceived && (
              <p className="mt-1.5 border-t border-neutral-100 pt-1.5 text-neutral-400">
                &ldquo;Received&rdquo; stays blank until the API records when a brand actually pays. Everything here is agreed, not banked.
              </p>
            )}
          </div>
        </details>
      )}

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
        <h2 className="flex-grow text-[11px] font-bold uppercase tracking-wide text-neutral-500">
          Campaigns{cards.length > 0 ? ` · ${cards.length}` : ""}
        </h2>
        <Link
          href={signedIn === false ? "/login" : "/import"}
          className="rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-semibold text-white"
        >
          + Import chat
        </Link>
      </div>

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
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-neutral-500">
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
          <li className="rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-[12px] leading-snug text-neutral-400">
            No campaigns yet. Import a WhatsApp export, paste text, or upload screenshots.
          </li>
        )}
      </ul>    </main>
  );
}
