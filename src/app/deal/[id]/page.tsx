"use client";

import SummaryBox, { type SummaryMentions } from "../../components/SummaryBox";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";

type Term = {
  id: string;
  kind: string;
  description: string;
  quote: string;
  status: "proposed" | "agreed" | "rejected" | "unclear";
  amount: number | null;
  source_message_id: string;
  messages: { body: string; sent_at: string; sender: string } | null;
};

type Message = { id: string; sender: string; sent_at: string; body: string };

type Outcome = { id: string; flag_kind: string; amount_at_risk: number; outcome: string };

type DealPayload = {
  deal: { id: string; client_name: string; app_source: string; is_demo: boolean };
  messages: Message[];
  terms: Term[];
  /** earlier rows of the same grouped kind, for the current row's history line */
  termHistory: Record<string, { id: string; description: string; amount: number | null }[]>;
  alerts: OpenAlert[];
  rateCard: { id: string; item: string; amount: number }[];
  outcomes: Outcome[];
  coverage: { app: string; dates: string[]; gaps: string[] };
};

type DealSummary = { summary: string | null; mentions?: SummaryMentions };

type CheckResult = {
  scopeChanged: boolean;
  newTerms: { kind: string; description: string; status: string; amount: number | null }[];
  moneyAtRisk: number;
  moneyAtRiskLabel: string | null;
  changes: { description: string; matchedItem: string | null; amount: number }[];
  suggestedReply: string | null;
  droppedByQuoteCheck: number;
};

/** One open-ask alert from the brand, computed on read by the API. */
type OpenAlert = {
  termId: string;
  flag: string;
  description: string;
  amount: number | null;
  previous: { description: string; amount: number | null } | null;
};

/** left colour bar per status, so the group a term is in reads at a glance on a phone */
const STATUS_BAR: Record<string, string> = {
  agreed: "border-l-green-600",
  proposed: "border-l-amber-500",
  rejected: "border-l-red-500",
  unclear: "border-l-neutral-400",
};

const STATUS_STYLE: Record<string, string> = {
  agreed: "bg-green-100 text-green-800",
  proposed: "bg-amber-100 text-amber-800",
  rejected: "bg-red-100 text-red-800",
  unclear: "bg-neutral-200 text-neutral-700",
};

function rm(n: number) {
  return "RM" + (Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2));
}

export default function DealPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<DealPayload | null>(null);
  const [newMsg, setNewMsg] = useState("");
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [repriceAmount, setRepriceAmount] = useState<string | null>(null);
  const [savingRecord, setSavingRecord] = useState(false);
  const [recordSaved, setRecordSaved] = useState(false);
  const [recordNote, setRecordNote] = useState<string | null>(null);
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  const [repriceError, setRepriceError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"ledger" | "check" | "rates">("ledger");

  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/api/deals/${id}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) {
          // someone else's deal, or a deal that no longer exists
          setLoadError(r.status === 404 ? "This deal was not found, or it belongs to another account." : d.error);
          return;
        }
        setData(d);
      })
      .catch(() => setLoadError("Could not load this deal."));
  }, [id]);

  useEffect(load, [load]);

  // the deal summary loads on its own (one ILMU call when the chat changed),
  // so the ledger shows at once; it is fetched again when messages are added
  const [summary, setSummary] = useState<DealSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const messageCount = data?.messages.length ?? 0;
  useEffect(() => {
    if (messageCount === 0) return;
    let cancelled = false;
    setSummaryError(null);
    fetch(`/api/deals/${id}/summary`)
      .then(async (r) => {
        const d = await r.json();
        if (cancelled) return;
        if (!r.ok) setSummaryError(d.error ?? "Couldn't write the summary.");
        else setSummary(d);
      })
      .catch(() => !cancelled && setSummaryError("Couldn't write the summary."));
    return () => {
      cancelled = true;
    };
  }, [id, messageCount]);

  async function runCheck() {
    setChecking(true);
    setCheck(null);
    try {
      const res = await fetch("/api/before-you-reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId: id, newMessage: newMsg }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      setRecordNote(null);
      setOutcomeNote(null);
      setCheck(d);
      setReplyDraft(d.suggestedReply ?? "");
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  /** Show the server's message (e.g. "the demo deal is read-only") instead of failing silently. */
  async function reportError(res: Response): Promise<boolean> {
    if (res.ok) return false;
    const d = await res.json().catch(() => ({}));
    alert(d.error ?? `Request failed (${res.status})`);
    return true;
  }

  async function logOutcome(outcome: "pushed_back" | "re_priced" | "accepted", amount?: number) {
    if (!check) return;
    const res = await fetch("/api/outcome", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dealId: id,
        flagKind: check.changes.map((c) => c.description).join("; ") || "scope change",
        amountAtRisk: amount ?? check.moneyAtRisk,
        outcome,
        termDescriptions: check.newTerms.map((t) => t.description),
        newPrice: amount,
      }),
    });
    if (await reportError(res)) return;
    const d = await res.json().catch(() => ({}));
    setOutcomeNote(
      d.settled > 0
        ? `Recorded — ${d.settled} term(s) in your ledger now show this decision.`
        : "Recorded."
    );
    setCheck(null);
    setNewMsg("");
    setRepriceAmount(null);
    load();
  }

  /** Re-priced: ask what the new agreed price is, so RM protected stays exact. */
  async function submitReprice() {
    const n = Number(repriceAmount);
    if (!repriceAmount || Number.isNaN(n) || n < 0) {
      setRepriceError("Enter the new price you negotiated (0 if you dropped it).");
      return;
    }
    setRepriceError(null);
    await logOutcome("re_priced", n);
  }

  /** Log the outcome of an open-ask alert from the banner (pushed back / re-priced / accepted). */
  async function resolveAlert(
    alert: OpenAlert,
    outcome: "pushed_back" | "re_priced" | "accepted",
    newPrice?: number
  ) {
    const res = await fetch("/api/outcome", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dealId: id,
        flagKind: alert.flag,
        amountAtRisk: newPrice ?? alert.amount ?? 0,
        outcome,
        // exact ids: a description match could catch a similar-sounding ask
        termIds: [alert.termId],
        newPrice,
      }),
    });
    if (await reportError(res)) return;
    const d = await res.json().catch(() => ({}));
    setOutcomeNote(
      d.settled > 0
        ? `Recorded — ${d.settled} term(s) in your ledger now show this decision.`
        : "Recorded."
    );
    load();
  }

  async function sendConfirmation() {
    if (!check?.suggestedReply) return;
    const recap = replyDraft || check.suggestedReply;
    setSavingRecord(true);
    const res = await fetch("/api/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dealId: id, recap }),
    });
    if (await reportError(res)) { setSavingRecord(false); return; }
    setSavingRecord(false);
    setRecordSaved(true);
    const d2 = await res.json();
    const parts: string[] = [];
    if (d2.confirmedTerms > 0) parts.push(`${d2.confirmedTerms} existing term(s) now Agreed`);
    if (d2.addedTerms > 0) parts.push(`${d2.addedTerms} new term(s) added to your ledger`);
    setRecordNote(
      parts.length > 0
        ? `Saved ✓ — ${parts.join("; ")}, backed by this written record. See the Ledger tab.`
        : "Saved ✓ — the recap did not name any open term, so statuses are unchanged."
    );
    load();
  }

  async function removeDeal() {
    if (!confirm("Delete this deal and its chat? This cannot be undone.")) return;
    const res = await fetch(`/api/deals/${id}/delete`, { method: "DELETE" });
    if (await reportError(res)) return;
    router.push("/");
  }

  if (loadError)
    return (
      <main className="mx-auto max-w-md p-6 text-sm text-neutral-500">
        <Link href="/" className="text-neutral-400">← All deals</Link>
        <p className="mt-4">{loadError}</p>
      </main>
    );
  if (!data) return <main className="mx-auto max-w-md p-6 text-neutral-400">Loading deal…</main>;

  const rmProtected = data.outcomes
    .filter((o) => o.outcome !== "accepted")
    .reduce((s, o) => s + Number(o.amount_at_risk), 0);

  // What the chat never covered. The gaps matter as much as what was agreed:
  // usage rights and payment date are the two that cost creators most often.
  const missingKinds = (["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date"] as const)
    .filter((k) => !data.terms.some((t) => t.kind === k))
    .map((k) => k.replace("_", " "));

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-24">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2.5 border-b border-neutral-200 bg-white px-4 py-3">
        <Link href="/" aria-label="Back to all deals" className="shrink-0 text-neutral-900">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </Link>
        <span className="min-w-0 flex-grow">
          <span className="block truncate text-[15px] font-semibold leading-tight">{data.deal.client_name}</span>
          <span className="block truncate text-[11px] text-neutral-500">{data.messages.length} messages</span>
        </span>
        <span className="shrink-0 rounded bg-neutral-800 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
          {data.deal.app_source}
        </span>
        {!data.deal.is_demo && (
          <button onClick={removeDeal} className="shrink-0 rounded border border-red-200 px-2 py-1 text-[11px] text-red-600">
            Delete
          </button>
        )}
      </header>

      {data.deal.is_demo && (
        <p className="mt-3 rounded bg-blue-50 px-2.5 py-1.5 text-[11px] leading-snug text-blue-800">
          Sample data — this demo deal is labelled as sample and needs no login.
        </p>
      )}

      {data.alerts?.length > 0 && (
        <div className="mt-3 rounded-xl border-2 border-red-400 bg-red-50 px-3 py-2.5">
          <p className="text-[13px] font-semibold text-red-800">New ask from the brand</p>
          <ul className="mt-1.5 space-y-2">
            {data.alerts.map((a) => (
              <li key={a.termId} className="text-[11px] leading-snug text-red-900">
                <span className="font-semibold">
                  {a.description}
                  {a.amount != null ? `, ${rm(a.amount)} unpaid` : ""}
                </span>
                {a.previous && (
                  <span className="block text-red-700">
                    (current: {a.previous.description}
                    {a.previous.amount != null ? ` ${rm(a.previous.amount)}` : ""})
                  </span>
                )}
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {(["pushed_back", "re_priced", "accepted"] as const).map((o) => (
                    <button
                      key={o}
                      onClick={() => resolveAlert(a, o)}
                      className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-medium text-red-800"
                    >
                      {o === "pushed_back" ? "Pushed back" : o === "re_priced" ? "Re-priced" : "Accepted"}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[10px] text-red-600">These asks are not agreed yet. Decide before you reply.</p>
        </div>
      )}

      <div className="mt-3 rounded-xl border border-neutral-200 bg-white px-4 py-3">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">RM protected on this deal</p>
        <p className="mt-1 text-[28px] font-bold leading-none tracking-tight">{rm(rmProtected)}</p>
        <p className="mt-1.5 text-[11px] leading-snug text-neutral-500">
          {rmProtected > 0
            ? `From ${data.outcomes.filter((o) => o.outcome !== "accepted").length} flag(s) you pushed back on or re-priced.`
            : "Counts up when you push back on or re-price a flagged ask."}
        </p>
      </div>

      {data.messages.length > 0 && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Deal summary</p>
          {summaryError ? (
            <p className="mt-1.5 text-[11px] leading-snug text-red-700">{summaryError}</p>
          ) : summary === null ? (
            <p className="mt-1.5 text-[11px] text-neutral-400">Writing the summary…</p>
          ) : (
            <SummaryBox summary={summary.summary} mentions={summary.mentions ?? null} compact />
          )}
        </div>
      )}

      {data.coverage.gaps.length > 0 && (
        <div className="mt-2.5 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#B4530A" strokeWidth="2" className="mt-px shrink-0" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16.5v.01" />
          </svg>
          <span className="text-[11px] leading-snug text-amber-900">
            {data.coverage.gaps.map((g) => <span key={g} className="block font-semibold">{g}</span>)}
            <span className="mt-0.5 block">Part of this deal may be on another app.</span>
          </span>
        </div>
      )}

      <div className="mt-3 flex gap-1.5">
        {(["ledger", "check", "rates"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-semibold ${
              tab === t
                ? "bg-neutral-900 text-white"
                : "border border-neutral-200 bg-white text-neutral-500"
            }`}
          >
            {t === "ledger" ? "Ledger" : t === "check" ? "Before you reply" : "Rate card"}
          </button>
        ))}
      </div>

      {tab === "ledger" && (
        <section className="mt-3 space-y-3">
          <p className="text-[11px] text-neutral-400">Every term links to the message it came from.</p>
          {(() => {
            const agreed = data.terms.filter((t) => t.status === "agreed");
            const pending = data.terms.filter((t) => t.status === "proposed" || t.status === "unclear");
            const rejected = data.terms.filter((t) => t.status === "rejected");
            const Group = ({ title, items, tone }: { title: string; items: Term[]; tone: string }) => (
              items.length === 0 ? null : (
                <div>
                  <h3 className={`text-[11px] font-bold uppercase tracking-wide ${tone}`}>
                    {title} · {items.length}
                  </h3>
                  <div className="mt-1.5 space-y-1.5">
                    {items.map((t) => <TermCard key={t.id} term={t} dealId={id} onSaved={load} demo={data.deal.is_demo} history={data.termHistory?.[t.id] ?? []} />)}
                  </div>
                </div>
              )
            );
            return (
              <>
                <Group title="Agreed" items={agreed} tone="text-green-700" />
                <Group title="Pending" items={pending} tone="text-amber-700" />
                <Group title="Declined" items={rejected} tone="text-neutral-500" />
                {data.terms.length === 0 && (
                  <p className="rounded-xl border border-dashed p-6 text-center text-sm text-neutral-400">
                    No terms extracted yet.
                  </p>
                )}
                {data.terms.length > 0 && missingKinds.length > 0 && (
                  <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-3 py-2.5 text-[11px] leading-snug text-neutral-600">
                    <span className="font-semibold text-neutral-900">Never mentioned:</span>{" "}
                    {missingKinds.join(" · ")}
                  </p>
                )}
              </>
            );
          })()}
        </section>
      )}

      {tab === "check" && (
        <section className="mt-4 space-y-4">
          <label className="block">
            <span className="text-sm font-medium">Paste the client&apos;s newest message</span>
            <textarea
              className="mt-1 h-28 w-full rounded-lg border p-3"
              value={newMsg}
              onChange={(e) => setNewMsg(e.target.value)}
              placeholder={'"Can add one Douyin video? Thursday can?"'}
            />
          </label>
          <button
            onClick={runCheck}
            disabled={checking || !newMsg}
            className="w-full rounded-xl bg-neutral-900 p-4 font-semibold text-white disabled:opacity-40"
          >
            {checking ? "Checking…" : "Check before you reply"}
          </button>

          {check && (
            <div className="space-y-3">
              {!check.scopeChanged && (
                <p className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm text-green-800">
                  No scope change — logged to the ledger, nothing flagged.
                </p>
              )}
              {check.scopeChanged && (
                <>
                  <div className="rounded-xl border-2 border-red-500 bg-red-50 p-4">
                    <p className="text-2xl font-bold text-red-700">
                      {check.moneyAtRisk > 0 ? check.moneyAtRiskLabel : "New ask — price it before saying yes"}
                    </p>
                    {check.moneyAtRisk === 0 && (
                      <p className="mt-1 text-sm text-red-800">
                        None of these asks match your rate card yet — set the price in the Rate card tab, then check again.
                      </p>
                    )}
                    <ul className="mt-2 list-disc pl-5 text-sm text-red-800">
                      {check.changes.map((c, i) => (
                        <li key={i}>
                          {c.description} {c.matchedItem ? `→ ${c.matchedItem} ${rm(c.amount)}` : "(not on your rate card yet)"}
                        </li>
                      ))}
                    </ul>
                  </div>
                  {check.suggestedReply && (
                    <div className="rounded-xl border p-4">
                      <p className="text-xs uppercase text-neutral-400">Suggested reply — edit it to say what you want, then copy and send it in the chat yourself</p>
                      <textarea
                        value={replyDraft}
                        onChange={(e) => { setReplyDraft(e.target.value); setRecordSaved(false); }}
                        className="mt-2 h-40 w-full rounded-lg border p-3 text-sm"
                      />
                      {copied && <p className="mt-1 text-xs text-green-700">Copied to clipboard ✓</p>}
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <button
                          onClick={async () => {
                            try { await navigator.clipboard.writeText(replyDraft); setCopied(true); setTimeout(() => setCopied(false), 2000); }
                            catch { // clipboard API blocked: fall back to manual selection
                              const ta = document.createElement("textarea");
                              ta.value = replyDraft; document.body.appendChild(ta); ta.select();
                              document.execCommand("copy"); document.body.removeChild(ta);
                              setCopied(true); setTimeout(() => setCopied(false), 2000);
                            }
                          }}
                          className="rounded-lg border-2 border-neutral-900 p-3 text-sm font-semibold"
                        >
                          Copy reply
                        </button>
                        <button
                          onClick={sendConfirmation}
                          disabled={savingRecord || recordSaved}
                          className={`rounded-lg p-3 text-sm font-semibold text-white disabled:opacity-50 ${recordSaved ? "bg-green-700" : "bg-neutral-900"}`}
                        >
                          {savingRecord ? "Saving…" : recordSaved ? "Saved ✓" : "Save as written record"}
                        </button>
                      </div>
                      {recordSaved && (
                        <p className="mt-2 text-xs text-green-700">Saved ✓ — now log the outcome below.</p>
                      )}
                    </div>
                  )}
                  <div className="rounded-xl border p-4">
                    <p className="text-sm font-medium">What happened after this flag?</p>
                    <p className="mt-1 text-xs text-neutral-400">This decides your RM protected total.</p>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {([
                        ["pushed_back", "I said no", "You declined the extra work"],
                        ["re_priced", "Re-priced", "You negotiated a new price"],
                        ["accepted", "I said yes", "You accepted it (not counted as protected)"],
                      ] as const).map(([o, label, hint]) => (
                        <button
                          key={o}
                          onClick={() => {
                            if (o === "re_priced") { setRepriceAmount(repriceAmount ?? ""); return; }
                            setRepriceAmount(null);
                            logOutcome(o);
                          }}
                          title={hint}
                          className={`rounded-lg border p-2 text-xs font-medium hover:bg-neutral-50 ${repriceAmount !== null && o === "re_priced" ? "border-2 border-neutral-900" : ""}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {repriceAmount !== null && (
                      <div className="mt-3 rounded-lg bg-neutral-50 p-3">
                        <p className="text-xs text-neutral-600">
                          What is the new price you negotiated? (RM at risk was {rm(check.moneyAtRisk)}; RM protected will count this amount instead.)
                        </p>
                        <div className="mt-2 flex gap-2">
                          <input
                            autoFocus
                            inputMode="decimal"
                            value={repriceAmount}
                            onChange={(e) => setRepriceAmount(e.target.value)}
                            placeholder="e.g. 300"
                            className="w-32 rounded-lg border p-2 text-sm"
                          />
                          <button
                            onClick={submitReprice}
                            className="flex-1 rounded-lg bg-neutral-900 p-2 text-sm font-medium text-white"
                          >
                            Log it
                          </button>
                          <button
                            onClick={() => { setRepriceAmount(null); setRepriceError(null); }}
                            className="rounded-lg border p-2 text-sm"
                          >
                            Cancel
                          </button>
                        </div>
                        {repriceError && <p className="mt-1 text-xs text-red-600">{repriceError}</p>}
                      </div>
                    )}
                  </div>
                </>
              )}
              {recordNote && !check && (
                <p className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm text-green-800">{recordNote}</p>
              )}
              {outcomeNote && !check && (
                <p className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700">{outcomeNote}</p>
              )}
              {check.droppedByQuoteCheck > 0 && (
                <p className="text-xs text-neutral-400">
                  {check.droppedByQuoteCheck} extracted term(s) dropped — their quoted words were not found in the message.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {tab === "rates" && <RateCardEditor dealId={id} initial={data.rateCard} onSaved={load} />}
    </main>
  );
}

function RateCardEditor({
  dealId,
  initial,
  onSaved,
}: {
  dealId: string;
  initial: { id: string; item: string; amount: number }[];
  onSaved: () => void;
}) {
  const [rows, setRows] = useState(
    initial.length > 0 ? initial.map((r) => ({ item: r.item, amount: String(r.amount) })) : [{ item: "", amount: "" }]
  );
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const res = await fetch("/api/rate-card", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dealId,
        items: rows
          .filter((r) => r.item && r.amount)
          .map((r) => ({ item: r.item, amount: Number(r.amount) })),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      // e.g. the demo deal is read-only
      const d = await res.json().catch(() => ({}));
      alert(d.error ?? `Could not save (${res.status})`);
      return;
    }
    onSaved();
  }

  return (
    <section className="mt-4 space-y-3">
      <p className="text-xs text-neutral-400">
        Set your rate card once — money-at-risk banners use these numbers.
      </p>
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <input
            className="flex-1 rounded-lg border p-3"
            placeholder="e.g. Douyin video"
            value={r.item}
            onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))}
          />
          <input
            className="w-28 rounded-lg border p-3"
            placeholder="RM"
            inputMode="numeric"
            value={r.amount}
            onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
          />
        </div>
      ))}
      <button
        onClick={() => setRows([...rows, { item: "", amount: "" }])}
        className="w-full rounded-lg border border-dashed p-2 text-sm"
      >
        + Add item
      </button>
      <button
        onClick={save}
        disabled={saving}
        className="w-full rounded-xl bg-neutral-900 p-4 font-semibold text-white disabled:opacity-40"
      >
        {saving ? "Saving…" : "Save rate card"}
      </button>
    </section>
  );
}

const KINDS = ["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date", "other"] as const;
const STATUSES = ["proposed", "agreed", "rejected", "unclear"] as const;

/** One ledger term with an edit form. Demo deals stay read-only. */
function TermCard({
  term,
  dealId,
  onSaved,
  demo,
  history,
}: {
  term: Term;
  dealId: string;
  onSaved: () => void;
  demo: boolean;
  history: { id: string; description: string; amount: number | null }[];
}) {
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState(term.kind);
  const [description, setDescription] = useState(term.description);
  const [status, setStatus] = useState(term.status);
  const [amount, setAmount] = useState(term.amount != null ? String(term.amount) : "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setErr(null);
    const patch: Record<string, unknown> = { kind, status, description };
    patch.amount = amount === "" ? null : Number(amount);
    try {
      const res = await fetch(`/api/deals/${dealId}/terms/${term.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      setEditing(false);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={`rounded-lg border border-l-[3px] bg-white px-3 py-2.5 ${STATUS_BAR[term.status]}`}>
      <div className="flex items-center gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">{term.kind.replace("_", " ")}</span>
        {term.status === "unclear" && (
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${STATUS_STYLE[term.status]}`}>unclear</span>
        )}
        <span className="flex-grow" />
        {term.amount != null && !editing && (
          <span className="text-sm font-bold tabular-nums">{rm(Number(term.amount))}</span>
        )}
        {!demo && !editing && (
          <button onClick={() => setEditing(true)} className="text-[11px] font-medium text-neutral-500 underline">Edit</button>
        )}
      </div>
      {!editing ? (
        <>
          <p className="mt-0.5 text-[13px] leading-snug">{term.description}</p>
          {history.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[11px] text-neutral-400">
                earlier: {history.map((h) => (h.amount != null ? rm(Number(h.amount)) : h.description)).join(" → ")}
              </summary>
              <ol className="mt-1 space-y-0.5 pl-4 text-[11px] text-neutral-400">
                {history.map((h) => (
                  <li key={h.id} className="list-decimal">{h.description}</li>
                ))}
              </ol>
            </details>
          )}
          {term.messages && (
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[11px] text-neutral-500">Show source message</summary>
              <blockquote className="mt-1.5 rounded bg-neutral-50 p-2 text-[11px] leading-snug text-neutral-600">
                “{term.quote}”
                <br />
                <span className="text-neutral-400">
                  {term.messages.sender} · {new Date(term.messages.sent_at).toLocaleString()}
                </span>
              </blockquote>
            </details>
          )}
        </>
      ) : (
        <div className="mt-3 space-y-2">
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="w-full rounded-lg border p-2 text-sm">
            {KINDS.map((k) => <option key={k} value={k}>{k.replace("_", " ")}</option>)}
          </select>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-lg border p-2 text-sm"
            placeholder="what was agreed"
          />
          <div className="flex gap-2">
            <select value={status} onChange={(e) => setStatus(e.target.value as Term["status"])} className="flex-1 rounded-lg border p-2 text-sm">
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              className="w-32 rounded-lg border p-2 text-sm"
              placeholder="RM (blank = none)"
            />
          </div>
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button
              onClick={save}
              disabled={saving || !description}
              className="flex-1 rounded-lg bg-neutral-900 p-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button onClick={() => setEditing(false)} className="rounded-lg border p-2 text-sm">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
