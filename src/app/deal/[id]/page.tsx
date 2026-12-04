"use client";

import SummaryBox, { type SummaryMentions } from "../../components/SummaryBox";
import { MAX_SCREENSHOTS, MAX_TOTAL_BASE64 } from "@/lib/screenshot";
import { shrinkImage } from "@/lib/shrinkImage";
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

type DealPayload = {
  deal: { id: string; client_name: string; app_source: string; is_demo: boolean; paid_at?: string | null };
  messages: Message[];
  terms: Term[];
  /** earlier rows of the same grouped kind, for the current row's history line */
  termHistory: Record<string, { id: string; description: string; amount: number | null }[]>;
  alerts: OpenAlert[];
  latestPrice: {
    termId: string;
    amount: number | null;
    description: string;
    status: string;
    quote: string;
    sentAt: string;
    earlier: { amount: number | null; description: string }[];
  } | null;
  coverage: { app: string; dates: string[]; gaps: string[] };
};

type DealSummary = { summary: string | null; mentions?: SummaryMentions };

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

  /** Show the server's message (e.g. "the demo deal is read-only") instead of failing silently. */
  async function reportError(res: Response): Promise<boolean> {
    if (res.ok) return false;
    const d = await res.json().catch(() => ({}));
    alert(d.error ?? `Request failed (${res.status})`);
    return true;
  }

  const [savingPaid, setSavingPaid] = useState(false);
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  async function setPaid(paid: boolean) {
    setSavingPaid(true);
    try {
      const res = await fetch(`/api/deals/${id}/paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid }),
      });
      if (await reportError(res)) return;
      load();
    } finally {
      setSavingPaid(false);
    }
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

  // screenshots (e.g. Xiaohongshu): read them, keep only what is new here
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<{ ok: boolean; text: string } | null>(null);
  async function addScreenshots(files: FileList | null) {
    if (!files || files.length === 0) return;
    setScanNote(null);
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length > MAX_SCREENSHOTS) {
      setScanNote({ ok: false, text: `Add at most ${MAX_SCREENSHOTS} screenshots at a time.` });
      return;
    }
    setScanning(true);
    try {
      const images = [];
      let total = 0;
      for (const f of list) {
        const img = await shrinkImage(f);
        total += img.data.length;
        images.push(img);
      }
      if (total > MAX_TOTAL_BASE64) {
        setScanNote({ ok: false, text: "Those screenshots are too big together — add fewer at a time." });
        return;
      }
      const res = await fetch(`/api/deals/${id}/screenshots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setScanNote({ ok: false, text: d.error ?? "Couldn't read the screenshots." });
        return;
      }
      setScanNote({
        ok: true,
        text:
          d.added > 0
            ? `Added ${d.added} new message${d.added === 1 ? "" : "s"}${d.alreadySaved > 0 ? ` · ${d.alreadySaved} were already here` : ""}.`
            : "Nothing new — every message in these screenshots is already in this campaign.",
      });
      load();
    } catch {
      setScanNote({ ok: false, text: "Couldn't read the screenshots." });
    } finally {
      setScanning(false);
    }
  }

  async function removeDeal() {
    if (!confirm("Delete this deal and its chat? This cannot be undone.")) return;
    const res = await fetch(`/api/deals/${id}/delete`, { method: "DELETE" });
    if (await reportError(res)) return;
    router.push("/");
  }

  if (loadError)
    return (
      <main className="mx-auto max-w-md p-6 text-sm text-neutral-700">
        <Link href="/" className="text-neutral-600">← All deals</Link>
        <p className="mt-4">{loadError}</p>
      </main>
    );
  if (!data) return <main className="mx-auto max-w-md p-6 text-neutral-600">Loading deal…</main>;

  const price = data.latestPrice;
  const priceStatus =
    price?.status === "agreed"
      ? { label: "Agreed", cls: "bg-green-100 text-green-800" }
      : price?.status === "rejected"
        ? { label: "Declined", cls: "bg-red-100 text-red-800" }
        : { label: "Pending", cls: "bg-amber-100 text-amber-800" };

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
          <span className="block truncate text-[11px] text-neutral-700">{data.messages.length} messages</span>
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
      {outcomeNote && (
        <p className="mt-2 rounded bg-green-50 px-2.5 py-1.5 text-[11px] leading-snug text-green-800">{outcomeNote}</p>
      )}

      <div className="mt-3 rounded-xl border border-neutral-200 bg-white px-4 py-3">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">Latest price</p>
        {price ? (
          <>
            <div className="mt-1 flex items-center gap-2">
              <p className="text-[28px] font-bold leading-none tracking-tight">
                {price.amount != null ? rm(price.amount) : "No amount"}
              </p>
              <span className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${priceStatus.cls}`}>
                {priceStatus.label}
              </span>
            </div>
            <p className="mt-1.5 text-[12px] leading-snug text-neutral-800">{price.description}</p>
            <p className="mt-1 text-[11px] leading-snug text-neutral-700">
              &ldquo;{price.quote}&rdquo; ·{" "}
              {new Date(price.sentAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
            </p>
            {price.earlier.length > 0 && (
              <p className="mt-1 text-[11px] text-neutral-700">
                Earlier: {price.earlier.map((e) => (e.amount != null ? rm(e.amount) : e.description)).join(" → ")} →{" "}
                <span className="font-semibold text-neutral-900">{price.amount != null ? rm(price.amount) : price.description}</span>
              </p>
            )}
            {priceStatus.label === "Pending" && (
              <p className="mt-1.5 text-[11px] text-amber-800">Not agreed yet — the other side hasn&apos;t said yes to this price.</p>
            )}
          </>
        ) : (
          <p className="mt-1 text-[12px] leading-snug text-neutral-700">No price in the chat yet.</p>
        )}
      </div>

      {data.messages.length > 0 && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">Deal summary</p>
          {summaryError ? (
            <p className="mt-1.5 text-[11px] leading-snug text-red-700">{summaryError}</p>
          ) : summary === null ? (
            <p className="mt-1.5 text-[11px] text-neutral-600">Writing the summary…</p>
          ) : (
            <SummaryBox summary={summary.summary} mentions={summary.mentions ?? null} compact />
          )}
        </div>
      )}

      {!data.deal.is_demo && (
        <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          {data.deal.paid_at ? (
            <>
              <span className="rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-green-800">
                Paid
              </span>
              <span className="flex-grow text-[12px] text-neutral-600">
                {new Date(data.deal.paid_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
              </span>
              <button
                onClick={() => setPaid(false)}
                disabled={savingPaid}
                className="text-[11px] text-neutral-700 underline disabled:opacity-50"
              >
                Undo
              </button>
            </>
          ) : (
            <>
              <span className="flex-grow text-[12px] text-neutral-600">Has the brand paid you?</span>
              <button
                onClick={() => setPaid(true)}
                disabled={savingPaid}
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {savingPaid ? "Saving…" : "Mark as paid"}
              </button>
            </>
          )}
        </div>
      )}

      {!data.deal.is_demo && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-grow">
              <span className="block text-[13px] font-semibold text-neutral-900">Add chat screenshots</span>
              <span className="block text-[11px] leading-snug text-neutral-700">
                Xiaohongshu or any app. We read them and add only the new messages.
              </span>
            </span>
            <label
              className={`shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-[12px] font-semibold text-white ${
                scanning ? "bg-neutral-500" : "bg-neutral-900"
              }`}
            >
              {scanning ? "Reading…" : "Upload"}
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={scanning}
                className="sr-only"
                onChange={(e) => {
                  addScreenshots(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          {scanNote && (
            <p className={`mt-1.5 text-[11px] leading-snug ${scanNote.ok ? "text-green-800" : "text-red-700"}`}>{scanNote.text}</p>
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

      <section className="mt-3 space-y-3">
          <p className="text-[11px] text-neutral-600">Every term links to the message it came from.</p>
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
                <Group title="Declined" items={rejected} tone="text-neutral-700" />
                {data.terms.length === 0 && (
                  <p className="rounded-xl border border-dashed p-6 text-center text-sm text-neutral-600">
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
    </main>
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
        <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">{term.kind.replace("_", " ")}</span>
        {term.status === "unclear" && (
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${STATUS_STYLE[term.status]}`}>unclear</span>
        )}
        <span className="flex-grow" />
        {term.amount != null && !editing && (
          <span className="text-sm font-bold tabular-nums">{rm(Number(term.amount))}</span>
        )}
        {!demo && !editing && (
          <button onClick={() => setEditing(true)} className="text-[11px] font-medium text-neutral-700 underline">Edit</button>
        )}
      </div>
      {!editing ? (
        <>
          <p className="mt-0.5 text-[13px] leading-snug">{term.description}</p>
          {history.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[11px] text-neutral-600">
                earlier: {history.map((h) => (h.amount != null ? rm(Number(h.amount)) : h.description)).join(" → ")}
              </summary>
              <ol className="mt-1 space-y-0.5 pl-4 text-[11px] text-neutral-600">
                {history.map((h) => (
                  <li key={h.id} className="list-decimal">{h.description}</li>
                ))}
              </ol>
            </details>
          )}
          {term.messages && (
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[11px] text-neutral-700">Show source message</summary>
              <blockquote className="mt-1.5 rounded bg-neutral-50 p-2 text-[11px] leading-snug text-neutral-600">
                “{term.quote}”
                <br />
                <span className="text-neutral-600">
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
