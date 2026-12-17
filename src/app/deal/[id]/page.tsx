"use client";

import CampaignStudio from "../../components/CampaignStudio";
import SummaryBox, { type SummaryMentions } from "../../components/SummaryBox";
import TermHint, { TERM_MEANING } from "../../components/TermHint";
import { LangToggle, useLang } from "@/lib/i18n";
import { shownApp } from "@/lib/campaignFilter";
import { formatRM, parseAmountInput } from "@/lib/money";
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

type Message = {
  id: string;
  sender: string;
  sent_at: string;
  body: string;
  /** where it came from (migration 0008); null for messages saved before */
  source?: string | null;
  source_ref?: string | null;
}

type DealPayload = {
  deal: {
    id: string;
    client_name: string;
    app_source: string;
    is_demo: boolean;
    shoot_date?: string | null;
    submission_deadline?: string | null;
    paid_at?: string | null;
    /** how much was actually paid (migration 0011); null = none recorded */
    paid_amount?: number | string | null;
  };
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
    /** the add-on fees on top of the main fee (migration 0009) */
    addons?: { termId: string; amount: number | null; description: string; status: string }[];
    /** main fee amount + agreed add-on amounts (null when nothing has an amount) */
    total?: number | null;
  } | null;
  /** what was added to this campaign, as deletable items */
  sources?: { kind: string; ref: string | null; count: number; first: string; last: string; label: string }[];
  coverage: { app: string; dates: string[]; gaps: string[]; gapList?: { from: string; to: string; days: number }[] };
};

type DealSummary = { summary: string | null; mentions?: SummaryMentions; agreed?: string[]; open?: string[] };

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

export default function DealPage() {
  const { t, date } = useLang();
  /** "Instagram chat with Glow" from the API, in the chosen language */
  const srcLabel = (label: string) => {
    const m = label.match(/^(\w+) chat with (.+)$/);
    return m ? t("{app} chat with {name}", { app: m[1] === "Chat" ? t("Chat") : m[1], name: m[2] }) : t(label);
  };
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<DealPayload | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  // bumped on every successful load, so the summary's Agreed / Still open
  // lists (built from the ledger) follow an edit, an outcome or a delete
  const [loadVersion, setLoadVersion] = useState(0);

  const load = useCallback(() => {
    fetch(`/api/deals/${id}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) {
          // someone else's deal, or a deal that no longer exists
          setLoadError(r.status === 404 ? "This campaign was not found, or it belongs to another account." : d.error);
          return;
        }
        setData(d);
        setLoadVersion((v) => v + 1);
      })
      .catch(() => setLoadError("Could not load this campaign."));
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
  }, [id, messageCount, loadVersion]);

  /**
   * Show the server's message (e.g. "the demo deal is read-only") on the
   * page instead of in alert(): in-app browsers and embedded views can block
   * alert(), and then a failed action would show nothing at all. A successful
   * action clears the previous error.
   */
  const [actionError, setActionError] = useState<string | null>(null);
  async function reportError(res: Response): Promise<boolean> {
    if (res.ok) {
      setActionError(null);
      return false;
    }
    const d = await res.json().catch(() => ({}));
    setActionError(d.error ?? t("Request failed ({n})", { n: res.status }));
    return true;
  }

  const [savingPaid, setSavingPaid] = useState(false);
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  /** the Mark-as-paid question is asked inline before anything is saved */
  const [confirming, setConfirming] = useState(false);
  async function setPaid(paid: boolean) {
    setSavingPaid(true);
    try {
      const res = await fetch(`/api/deals/${id}/paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid }),
      });
      if (await reportError(res)) return;
      setConfirming(false);
      await load();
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
    if (await reportError(res)) return false;
    const d = await res.json().catch(() => ({}));
    setOutcomeNote(
      d.settled > 0
        ? t("Recorded — {n} term(s) in your ledger now show this decision.", { n: d.settled })
        : t("Recorded.")
    );
    load();
    return true;
  }

  // Re-priced asks for the new price first, inline under that ask
  const [repricing, setRepricing] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState("");
  const [priceErr, setPriceErr] = useState<string | null>(null);
  async function saveRepriced(a: OpenAlert) {
    const parsed = parseAmountInput(priceDraft);
    if (!parsed.ok || parsed.amount == null) {
      setPriceErr(t("Enter the amount in numbers, e.g. 700"));
      return;
    }
    setPriceErr(null);
    if (await resolveAlert(a, "re_priced", parsed.amount)) setRepricing(null);
  }

  // screenshots (e.g. Xiaohongshu): read them, keep only what is new here
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<{ ok: boolean; text: string } | null>(null);
  async function addScreenshots(files: FileList | null) {
    if (!files || files.length === 0) return;
    setScanNote(null);
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    // files were chosen but none is an image (a PDF or a .zip): no request,
    // a plain sentence instead of the validator's array wording
    if (list.length === 0) {
      setScanNote({ ok: false, text: t("Choose image files (PNG or JPG).") });
      return;
    }
    if (list.length > MAX_SCREENSHOTS) {
      setScanNote({ ok: false, text: t("Add at most {n} screenshots at a time.", { n: MAX_SCREENSHOTS }) });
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
        setScanNote({ ok: false, text: t("Those screenshots are too big together — add fewer at a time.") });
        return;
      }
      const res = await fetch(`/api/deals/${id}/screenshots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setScanNote({ ok: false, text: d.error ?? t("Couldn't read the screenshots.") });
        return;
      }
      setScanNote({
        ok: true,
        text:
          d.added > 0
            ? t(d.added === 1 ? "Added {n} new message" : "Added {n} new messages", { n: d.added }) +
              (d.alreadySaved > 0 ? t(" · {n} were already here", { n: d.alreadySaved }) : "") +
              "."
            : t("Nothing new — every message in these screenshots is already in this campaign."),
      });
      load();
    } catch {
      setScanNote({ ok: false, text: t("Couldn't read the screenshots.") });
    } finally {
      setScanning(false);
    }
  }

  // the three deletes ask on the page (Confirm / Cancel), like Mark as paid:
  // in-app browsers can suppress confirm(), and then Delete did nothing
  /** the item whose "Delete all" question is open */
  const [askRemove, setAskRemove] = useState<string | null>(null);
  async function removeSource(src: { kind: string; ref: string | null; label: string; count: number }) {
    const res = await fetch(`/api/deals/${id}/sources`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: src.kind, ref: src.ref }),
    });
    if (await reportError(res)) return;
    setAskRemove(null);
    // the notes spoke about messages that are gone now
    setOutcomeNote(null);
    setScanNote(null);
    load();
  }

  // picking single messages to delete, inside one "In this campaign" item
  const [choosing, setChoosing] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [askPicked, setAskPicked] = useState(false);
  async function deletePicked() {
    if (picked.size === 0) return;
    const res = await fetch(`/api/deals/${id}/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [...picked] }),
    });
    if (await reportError(res)) return;
    setAskPicked(false);
    setPicked(new Set());
    setChoosing(null);
    setOutcomeNote(null);
    setScanNote(null);
    load();
  }

  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  async function saveName() {
    const name = nameDraft.trim();
    if (!name || name === data?.deal.client_name) {
      setRenaming(false);
      return;
    }
    const res = await fetch(`/api/deals/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (await reportError(res)) return;
    setRenaming(false);
    load();
  }

  const [askDeal, setAskDeal] = useState(false);
  async function removeDeal() {
    const res = await fetch(`/api/deals/${id}/delete`, { method: "DELETE" });
    if (await reportError(res)) return;
    router.push("/");
  }

  if (loadError)
    return (
      <main className="mx-auto max-w-md p-6 text-sm text-neutral-700">
        <Link href="/" className="text-neutral-600">{t("← All campaigns")}</Link>
        <p className="mt-4">{t(loadError)}</p>
      </main>
    );
  if (!data) return <main className="mx-auto max-w-md p-6 text-neutral-600">{t("Loading campaign…")}</main>;

  const price = data.latestPrice;
  const priceAddons = price?.addons ?? [];
  const priceStatus =
    price?.status === "agreed"
      ? { label: "Agreed", cls: "bg-green-100 text-green-800" }
      : price?.status === "rejected"
        ? { label: "Declined", cls: "bg-red-100 text-red-800" }
        : { label: "Pending", cls: "bg-amber-100 text-amber-800" };
  // the amount the paid button names: the total (fee + agreed add-ons) or the
  // amount; null when no price row has a number (no button then)
  const paidAmount = price ? price.total ?? price.amount : null;
  // the amount stored when it was marked paid (0011); deals marked paid
  // before it stay paid with no recorded amount
  const recordedPaidAmount =
    data.deal.paid_amount != null ? Number(data.deal.paid_amount) : null;

  // What the chat never covered. The gaps matter as much as what was agreed:
  // usage rights and payment date are the two that cost creators most often.
  const missingKinds = (["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date"] as const).filter(
    (k) => !data.terms.some((t) => t.kind === k)
  );

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-24">
      {/* below 480 px the name gets its own row (it may wrap), with Back, the
          app badge, Delete and the language switch on the row above it */}
      <header className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 border-b border-neutral-200 bg-white px-4 py-1.5">
        <Link href="/" aria-label={t("Back to all campaigns")} className="-ml-3 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center text-neutral-900">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </Link>
        <span className="order-last w-full min-w-0 pb-1.5 min-[480px]:order-none min-[480px]:w-auto min-[480px]:flex-1 min-[480px]:pb-0">
          {renaming ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                saveName();
              }}
            >
              <input
                autoFocus
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setRenaming(false)}
                aria-label={t("Campaign name")}
                className="min-w-0 flex-grow rounded-md border border-neutral-400 px-2 py-1 text-[14px] font-semibold"
              />
              <button type="submit" className="shrink-0 rounded-md bg-neutral-900 px-2 py-1 text-[11px] font-semibold text-white">
                {t("Save")}
              </button>
            </form>
          ) : (
            <span className="flex items-center gap-1.5">
              <h1 className="min-w-0 break-words text-[15px] font-semibold leading-tight min-[480px]:truncate">{data.deal.client_name}</h1>
              {!data.deal.is_demo && (
                <button
                  onClick={() => {
                    setNameDraft(data.deal.client_name);
                    setRenaming(true);
                  }}
                  aria-label={t("Rename campaign")}
                  className="-my-3 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-neutral-700 hover:bg-neutral-100"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
                  </svg>
                </button>
              )}
            </span>
          )}
          <span className="block truncate text-[11px] text-neutral-700">{t("{n} messages", { n: data.messages.length })}</span>
        </span>
        <span className="ml-auto shrink-0 rounded bg-neutral-800 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
          {(() => {
            const app = shownApp(data.deal.app_source, data.messages.map((m) => m.source));
            return app === "screenshots" ? t("Screenshots") : app;
          })()}
        </span>
        {!data.deal.is_demo && (
          <button
            onClick={() => setAskDeal(true)}
            aria-expanded={askDeal}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded border border-red-200 px-3 text-[11px] text-red-600"
          >
            {t("Delete")}
          </button>
        )}
        <LangToggle />
      </header>

      {askDeal && (
        <div role="group" aria-label={t("Delete")} className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5">
          <p className="text-[12px] font-medium leading-snug text-red-900">
            {t("Delete this campaign and its chat? This cannot be undone.")}
          </p>
          <div className="mt-2 flex gap-2">
            <button onClick={removeDeal} className="rounded-lg bg-red-600 px-3 py-1.5 text-[12px] font-semibold text-white">
              {t("Confirm")}
            </button>
            <button
              onClick={() => setAskDeal(false)}
              className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-[12px] font-medium text-neutral-700"
            >
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}

      {data.deal.is_demo && (
        <p className="mt-3 rounded bg-blue-50 px-2.5 py-1.5 text-[11px] leading-snug text-blue-800">
          {t("Sample data — this demo campaign is labelled as sample and needs no login.")}
        </p>
      )}

      {actionError && (
        <p role="alert" className="mt-3 rounded bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-800">
          {t(actionError)}
        </p>
      )}

      {data.alerts?.length > 0 && (
        <div className="mt-3 rounded-xl border-2 border-red-400 bg-red-50 px-3 py-2.5">
          <p className="text-[13px] font-semibold text-red-800">{t("New ask from the brand")}</p>
          <ul className="mt-1.5 space-y-2">
            {data.alerts.map((a) => (
              <li key={a.termId} className="text-[11px] leading-snug text-red-900">
                <span className="font-semibold">
                  {a.description}
                  {a.amount != null ? `, ${formatRM(a.amount)} unpaid` : ""}
                </span>
                {a.previous && (
                  <span className="block text-red-700">
                    (current: {a.previous.description}
                    {a.previous.amount != null ? ` ${formatRM(a.previous.amount)}` : ""})
                  </span>
                )}
                {/* the demo deal is read-only: no decision buttons to tap */}
                {!data.deal.is_demo &&
                  (repricing === a.termId ? (
                    <form
                      className="mt-1 flex flex-wrap items-center gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        saveRepriced(a);
                      }}
                    >
                      <label htmlFor={`reprice-${a.termId}`} className="text-[10px] font-medium text-red-800">
                        {t("New price (RM)")}
                      </label>
                      <input
                        id={`reprice-${a.termId}`}
                        autoFocus
                        inputMode="decimal"
                        value={priceDraft}
                        onChange={(e) => setPriceDraft(e.target.value)}
                        className="w-24 rounded-lg border border-red-300 bg-white px-2 py-1 text-[11px] text-neutral-900"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-red-700 px-2 py-1 text-[10px] font-semibold text-white"
                      >
                        {t("Save")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRepricing(null);
                          setPriceErr(null);
                        }}
                        className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-medium text-red-800"
                      >
                        {t("Cancel")}
                      </button>
                      {priceErr && <span className="w-full text-[10px] text-red-700">{priceErr}</span>}
                    </form>
                  ) : (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {(["pushed_back", "re_priced", "accepted"] as const).map((o) => (
                        <button
                          key={o}
                          onClick={() => {
                            if (o === "re_priced") {
                              setRepricing(a.termId);
                              setPriceDraft("");
                              setPriceErr(null);
                              return;
                            }
                            resolveAlert(a, o);
                          }}
                          className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-medium text-red-800"
                        >
                          {o === "pushed_back" ? t("Pushed back") : o === "re_priced" ? t("Re-priced") : t("Accepted")}
                        </button>
                      ))}
                    </div>
                  ))}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[10px] text-red-600">{t("These asks are not agreed yet. Decide before you reply.")}</p>
        </div>
      )}
      {outcomeNote && (
        <p className="mt-2 rounded bg-green-50 px-2.5 py-1.5 text-[11px] leading-snug text-green-800">{outcomeNote}</p>
      )}

      <div className="mt-3 rounded-xl border border-neutral-200 bg-white px-4 py-3">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">{t("Latest price")}</p>
        {price ? (
          <>
            <div className="mt-1 flex items-center gap-2">
              {/* with add-ons the big number is the total (main fee + agreed add-ons) */}
              <p className="text-[28px] font-bold leading-none tracking-tight">
                {price.total != null ? formatRM(price.total) : price.amount != null ? formatRM(price.amount) : t("No amount")}
              </p>
              {priceStatus.label && (
                <span className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${priceStatus.cls}`}>
                  {t(priceStatus.label)}
                </span>
              )}
            </div>
            {priceAddons.length > 0 && (
              <ul className="mt-1 space-y-0.5">
                {priceAddons.map((a) => (
                  <li key={a.termId} className="text-[12px] leading-snug text-neutral-700">
                    + {a.amount != null ? formatRM(a.amount) : t("No amount")} {a.description} ·{" "}
                    {t(a.status === "agreed" ? "Agreed" : "Pending")}
                  </li>
                ))}
              </ul>
            )}
            {price.description ? (
              <p className="mt-1.5 text-[12px] leading-snug text-neutral-800">{price.description}</p>
            ) : (
              <p className="mt-1.5 text-[12px] leading-snug text-neutral-700">{t("No main price yet")}</p>
            )}
            {price.quote && (
              <p className="mt-1 text-[11px] leading-snug text-neutral-700">
                &ldquo;{price.quote}&rdquo; ·{" "}
                {date(price.sentAt)}
              </p>
            )}
            {price.earlier.length > 0 && (
              <p className="mt-1 text-[11px] text-neutral-700">
                {t("Earlier:")} {price.earlier.map((e) => (e.amount != null ? formatRM(e.amount) : e.description)).join(" → ")} →{" "}
                <span className="font-semibold text-neutral-900">{price.amount != null ? formatRM(price.amount) : price.description}</span>
              </p>
            )}
            {priceStatus.label === "Pending" && (
              <p className="mt-1.5 text-[11px] text-amber-800">{t("Not agreed yet — the other side hasn't said yes to this price.")}</p>
            )}
          </>
        ) : (
          <p className="mt-1 text-[12px] leading-snug text-neutral-700">{t("No price in the chat yet.")}</p>
        )}
      </div>

      {data.messages.length > 0 && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">{t("Deal summary")}</p>
          {summaryError ? (
            <p className="mt-1.5 text-[11px] leading-snug text-red-700">{t(summaryError)}</p>
          ) : summary === null ? (
            <p className="mt-1.5 text-[11px] text-neutral-600">{t("Writing the summary…")}</p>
          ) : (
            <SummaryBox
              summary={summary.summary}
              mentions={summary.mentions ?? null}
              agreed={summary.agreed ?? []}
              open={summary.open ?? []}
              compact
            />
          )}
        </div>
      )}

      {!data.deal.is_demo && (
        data.deal.paid_at ? (
          <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
            <span className="rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-green-800">
              {t("Paid")}
            </span>
            <span className="flex-grow text-[12px] text-neutral-600">
              {recordedPaidAmount != null
                ? t("Paid {amount} · {date}", {
                    amount: formatRM(recordedPaidAmount),
                    date: date(data.deal.paid_at, "long"),
                  })
                : t("Paid · no amount recorded")}
            </span>
            <button
              onClick={() => setPaid(false)}
              disabled={savingPaid}
              className="-my-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[11px] text-neutral-700 underline disabled:opacity-50"
            >
              {t("Undo")}
            </button>
          </div>
        ) : paidAmount == null ? (
          <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
            <p className="text-[12px] leading-snug text-neutral-600">
              {t("No price yet — the campaign can be marked paid once its chat or you set a price.")}
            </p>
          </div>
        ) : (
          <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
            {confirming ? (
              <div>
                {priceStatus.label === "Pending" && price?.amount != null && (
                  <p className="mb-1.5 text-[12px] leading-snug text-amber-800">
                    {t("The price {price} is still pending.", { price: formatRM(price.amount) })}
                  </p>
                )}
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-grow text-[12px] font-medium text-neutral-900">
                    {t("Mark {amount} as paid today?", { amount: formatRM(paidAmount) })}
                  </span>
                  <button
                    onClick={() => setPaid(true)}
                    disabled={savingPaid}
                    className="rounded-lg bg-neutral-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
                  >
                    {t("Confirm")}
                  </button>
                  <button
                    onClick={() => setConfirming(false)}
                    disabled={savingPaid}
                    className="rounded-lg border border-neutral-300 px-3 py-1.5 text-[12px] font-medium text-neutral-700 disabled:opacity-50"
                  >
                    {t("Cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="flex-grow text-[12px] text-neutral-600">{t("Has the brand paid you?")}</span>
                <button
                  onClick={() => setConfirming(true)}
                  disabled={savingPaid}
                  className="rounded-lg bg-neutral-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
                >
                  {savingPaid ? t("Saving…") : t("Mark {amount} as paid", { amount: formatRM(paidAmount) })}
                </button>
              </div>
            )}
          </div>
        )
      )}

      {!data.deal.is_demo && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-grow">
              <span className="block text-[13px] font-semibold text-neutral-900">{t("Add chat screenshots")}</span>
              <span className="block text-[11px] leading-snug text-neutral-700">
                {t("Xiaohongshu or any app. We read them and add only the new messages.")}
              </span>
            </span>
            <label
              className={`shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-[12px] font-semibold text-white ${
                scanning ? "bg-neutral-500" : "bg-neutral-900"
              }`}
            >
              {scanning ? t("Reading…") : t("Upload")}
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

      {!data.deal.is_demo && (data.sources?.length ?? 0) > 0 && (
        <div className="mt-2.5 rounded-xl border border-neutral-200 bg-white px-3 py-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">{t("In this campaign")}</p>
          <ul className="mt-1.5 divide-y divide-neutral-100">
            {data.sources!.map((src) => {
              const key = `${src.kind}|${src.ref ?? ""}`;
              const inItem = data.messages.filter((m) =>
                src.kind === "earlier"
                  ? !(m.source && m.source_ref)
                  : m.source === src.kind && m.source_ref === src.ref
              );
              const isOpen = choosing === key;
              return (
                <li key={key} className="py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-grow">
                      <span className="block truncate text-[12px] font-medium text-neutral-900">{srcLabel(src.label)}</span>
                      <span className="block text-[11px] text-neutral-700">
                        {t(src.count === 1 ? "{n} message" : "{n} messages", { n: src.count })} ·{" "}
                        {date(src.first)}
                        {src.first.slice(0, 10) !== src.last.slice(0, 10)
                          ? ` – ${date(src.last)}`
                          : ""}
                      </span>
                    </span>
                    <button
                      onClick={() => {
                        setChoosing(isOpen ? null : key);
                        setPicked(new Set());
                        setAskPicked(false);
                      }}
                      aria-expanded={isOpen}
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md border border-neutral-300 px-3 text-[11px] font-medium text-neutral-800"
                    >
                      {isOpen ? t("Close") : t("Choose")}
                    </button>
                    <button
                      onClick={() => setAskRemove(key)}
                      aria-expanded={askRemove === key}
                      aria-label={t("Delete all of {label}", { label: srcLabel(src.label) })}
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md border border-red-200 px-3 text-[11px] font-medium text-red-700"
                    >
                      {t("Delete all")}
                    </button>
                  </div>
                  {askRemove === key && (
                    <div className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2">
                      <p className="text-[11px] font-medium leading-snug text-red-900">
                        {t("Remove “{label}” ({n} messages) and the terms taken from it? This cannot be undone.", {
                          label: srcLabel(src.label),
                          n: src.count,
                        })}
                        {src.kind === "chat" ? t(" New messages from this chat won't be added any more.") : ""}
                      </p>
                      <div className="mt-1.5 flex gap-2">
                        <button
                          onClick={() => removeSource(src)}
                          className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          {t("Confirm")}
                        </button>
                        <button
                          onClick={() => setAskRemove(null)}
                          className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700"
                        >
                          {t("Cancel")}
                        </button>
                      </div>
                    </div>
                  )}
                  {isOpen && (
                    <div className="mt-2 rounded-lg border border-neutral-200 bg-[#FBFAF8] p-2">
                      <div className="flex items-center gap-2 pb-1.5">
                        <label className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-800">
                          <input
                            type="checkbox"
                            aria-label={t("Select all messages")}
                            className="accent-neutral-900"
                            checked={inItem.length > 0 && inItem.every((m) => picked.has(m.id))}
                            onChange={(e) => setPicked(e.target.checked ? new Set(inItem.map((m) => m.id)) : new Set())}
                          />
                          {t("Select all")}
                        </label>
                        <span className="flex-grow" />
                        <button
                          onClick={() => setAskPicked(true)}
                          disabled={picked.size === 0}
                          aria-expanded={askPicked}
                          className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
                        >
                          {t("Delete {n} selected", { n: picked.size > 0 ? picked.size : "" })}
                        </button>
                      </div>
                      {askPicked && picked.size > 0 && (
                        <div className="mb-1.5 rounded-md border border-red-200 bg-red-50 p-2">
                          <p className="text-[11px] font-medium leading-snug text-red-900">
                            {t("Delete {n} message(s) and the terms taken from them? This cannot be undone.", { n: picked.size })}
                          </p>
                          <div className="mt-1.5 flex gap-2">
                            <button
                              onClick={deletePicked}
                              className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              {t("Confirm")}
                            </button>
                            <button
                              onClick={() => setAskPicked(false)}
                              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700"
                            >
                              {t("Cancel")}
                            </button>
                          </div>
                        </div>
                      )}
                      <ul className="max-h-72 space-y-1 overflow-y-auto">
                        {inItem.map((m) => (
                          <li key={m.id}>
                            <label className="flex cursor-pointer gap-2 rounded-md bg-white px-2 py-1.5">
                              <input
                                type="checkbox"
                                aria-label={t("Select message from {sender}, {time}", {
                                  sender: m.sender === "creator" ? t("Me") : t("Client"),
                                  time: date(m.sent_at, "dateTime"),
                                })}
                                className="mt-0.5 shrink-0 accent-neutral-900"
                                checked={picked.has(m.id)}
                                onChange={(e) => {
                                  const next = new Set(picked);
                                  if (e.target.checked) next.add(m.id);
                                  else next.delete(m.id);
                                  setPicked(next);
                                }}
                              />
                              <span className="min-w-0">
                                <span className="block text-[10px] font-semibold uppercase tracking-wide text-neutral-700">
                                  {m.sender === "creator" ? t("Me") : t("Client")} ·{" "}
                                  {date(m.sent_at, "dateTime")}
                                </span>
                                <span className="block whitespace-pre-wrap break-words text-[12px] leading-snug text-neutral-900">
                                  {m.body}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {data.coverage.gaps.length > 0 && (
        <div className="mt-2.5 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#B4530A" strokeWidth="2" className="mt-px shrink-0" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16.5v.01" />
          </svg>
          <span className="text-[11px] leading-snug text-amber-900">
            {(data.coverage.gapList ?? []).map((g) => (
              <span key={`${g.from}|${g.to}`} className="block font-semibold">
                {t("{from} → {to} ({n} days with no messages)", { from: date(g.from, "long"), to: date(g.to, "long"), n: g.days })}
              </span>
            ))}
            <span className="mt-0.5 block">{t("Part of this campaign may be on another app.")}</span>
          </span>
        </div>
      )}

      <section className="mt-3 space-y-3">
          <p className="text-[11px] text-neutral-600">{t("Every term links to the message it came from.")}</p>
          {(() => {
            const agreed = data.terms.filter((t) => t.status === "agreed");
            const pending = data.terms.filter((t) => t.status === "proposed" || t.status === "unclear");
            const rejected = data.terms.filter((t) => t.status === "rejected");
            // a plain function call, not a component: a component defined
            // in here is a new type on every render, so React would remount
            // every TermCard (and close an open Edit form) whenever the page
            // re-renders, e.g. when the summary arrives
            const group = (key: string, title: string, items: Term[], tone: string) =>
              items.length === 0 ? null : (
                <div key={key}>
                  <h3 className={`text-[11px] font-bold uppercase tracking-wide ${tone}`}>
                    {title} · {items.length}
                  </h3>
                  <div className="mt-1.5 space-y-1.5">
                    {items.map((t) => <TermCard key={t.id} term={t} dealId={id} onSaved={load} demo={data.deal.is_demo} history={data.termHistory?.[t.id] ?? []} />)}
                  </div>
                </div>
              );
            return (
              <>
                {group("agreed", t("Agreed"), agreed, "text-green-700")}
                {group("pending", t("Pending"), pending, "text-amber-700")}
                {group("declined", t("Declined"), rejected, "text-neutral-700")}
                {data.terms.length === 0 && (
                  <p className="rounded-xl border border-dashed p-6 text-center text-sm text-neutral-600">
                    {t("No terms extracted yet.")}
                  </p>
                )}
                {data.terms.length > 0 && missingKinds.length > 0 && (
                  <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-3 py-2.5 text-[11px] leading-snug text-neutral-600">
                    <span className="font-semibold text-neutral-900">{t("Never mentioned:")}</span>{" "}
                    {missingKinds.map((k, i) => (
                      <span key={k}>
                        {i > 0 && " · "}
                        <TermHint kind={k}>
                          <span className="underline decoration-dotted underline-offset-2">{t(TERM_MEANING[k].label)}</span>
                        </TermHint>
                      </span>
                    ))}
                  </p>
                )}
              </>
            );
          })()}
      </section>
      {!data.deal.is_demo && (
        <CampaignStudio key={id} id={id} shootDate={data.deal.shoot_date}
          deadline={data.deal.submission_deadline}
          terms={data.terms.filter((term) => term.kind === "deadline" && term.status !== "rejected")} />
      )}
    </main>
  );
}

const KINDS = ["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date", "other"] as const;
const STATUSES = ["proposed", "agreed", "rejected", "unclear"] as const;

/** One ledger term with an edit form. Demo deals stay read-only. */
const STATUS_LABEL: Record<string, string> = { proposed: "Proposed", agreed: "Agreed", rejected: "Declined", unclear: "Unclear" };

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
  const { t, date } = useLang();
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState(term.kind);
  const [description, setDescription] = useState(term.description);
  const [status, setStatus] = useState(term.status);
  const [amount, setAmount] = useState(term.amount != null ? String(term.amount) : "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    const patch: Record<string, unknown> = { kind, status, description };
    // "RM700" and "1,200" read; text like "abc" is refused here instead of
    // turning into NaN, which JSON would silently store as no amount
    const amountParsed = parseAmountInput(amount);
    if (!amountParsed.ok) {
      setErr(t("Enter the amount in numbers, e.g. 700"));
      return;
    }
    patch.amount = amountParsed.amount;
    setSaving(true);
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
        <TermHint kind={term.kind}>
          <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600 underline decoration-dotted underline-offset-2">
            {TERM_MEANING[term.kind] ? t(TERM_MEANING[term.kind].label) : term.kind.replace("_", " ")}
          </span>
        </TermHint>
        {term.status === "unclear" && (
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${STATUS_STYLE[term.status]}`}>{t("unclear")}</span>
        )}
        <span className="flex-grow" />
        {term.amount != null && !editing && (
          <span className="text-sm font-bold tabular-nums">{formatRM(Number(term.amount))}</span>
        )}
        {!demo && !editing && (
          <button
            onClick={() => setEditing(true)}
            className="-my-3 -mr-2 inline-flex min-h-11 min-w-11 items-center justify-center text-[11px] font-medium text-neutral-700 underline"
          >
            {t("Edit")}
          </button>
        )}
      </div>
      {!editing ? (
        <>
          <p className="mt-0.5 text-[13px] leading-snug">{term.description}</p>
          {history.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[11px] text-neutral-600">
                {t("earlier:")} {history.map((h) => (h.amount != null ? formatRM(Number(h.amount)) : h.description)).join(" → ")}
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
              <summary className="cursor-pointer text-[11px] text-neutral-700">{t("Show source message")}</summary>
              <blockquote className="mt-1.5 rounded bg-neutral-50 p-2 text-[11px] leading-snug text-neutral-600">
                “{term.quote}”
                <br />
                <span className="text-neutral-600">
                  {term.messages.sender} · {date(term.messages.sent_at, "dateTime")}
                </span>
              </blockquote>
            </details>
          )}
        </>
      ) : (
        <div className="mt-3 space-y-2">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t("Term type")} className="w-full rounded-lg border p-2 text-sm">
            {KINDS.map((k) => <option key={k} value={k}>{TERM_MEANING[k] ? t(TERM_MEANING[k].label) : k}</option>)}
          </select>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-label={t("What was agreed")}
            className="w-full rounded-lg border p-2 text-sm"
            placeholder={t("what was agreed")}
          />
          <div className="flex gap-2">
            <select value={status} onChange={(e) => setStatus(e.target.value as Term["status"])} aria-label={t("Status")} className="flex-1 rounded-lg border p-2 text-sm">
              {STATUSES.map((s) => <option key={s} value={s}>{t(STATUS_LABEL[s])}</option>)}
            </select>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              aria-label={t("Amount in RM")}
              className="w-32 rounded-lg border p-2 text-sm"
              placeholder={t("RM (blank = none)")}
            />
          </div>
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button
              onClick={save}
              disabled={saving || !description}
              className="flex-1 rounded-lg bg-neutral-900 p-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {saving ? t("Saving…") : t("Save")}
            </button>
            <button onClick={() => setEditing(false)} className="rounded-lg border p-2 text-sm">{t("Cancel")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
