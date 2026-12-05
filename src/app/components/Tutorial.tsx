"use client";

import { useEffect, useState } from "react";
import { useLang } from "@/lib/i18n";

/**
 * The "How BriefCheck works" tour: five steps, each with a small drawn
 * example of the screen it talks about (no real data). It opens by itself
 * once for a new account (see shouldAutoOpenTour) and from the Get started
 * tab any time. The last step's button goes to the app connections.
 */

const SEEN_KEY = "bc:tutorialSeen";

/** Ids that have seen (or skipped) the tour in this browser; "all" turns it off (e2e). */
function seenList(): string[] {
  try {
    return (window.localStorage.getItem(SEEN_KEY) ?? "").split(",").filter(Boolean);
  } catch {
    return ["all"]; // storage blocked: never nag
  }
}

export function markTourSeen(userId: string | null) {
  try {
    const list = seenList();
    const id = userId ?? "anon";
    if (!list.includes(id)) window.localStorage.setItem(SEEN_KEY, [...list, id].join(","));
  } catch {
    /* ignore */
  }
}

/** A new account: nothing connected and no campaigns, and the tour not seen yet. */
export function shouldAutoOpenTour(userId: string | null, campaigns: number, connected: number): boolean {
  if (campaigns > 0 || connected > 0) return false;
  const list = seenList();
  return !list.includes("all") && !list.includes(userId ?? "anon");
}

type Step = { title: string; body: string; art: () => React.ReactNode };

function Pill({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${className}`}>{children}</span>;
}

export default function Tutorial({
  open,
  onClose,
  onConnect,
}: {
  open: boolean;
  onClose: () => void;
  /** the last step's button: go to the app connections */
  onConnect: () => void;
}) {
  const { t } = useLang();
  const [i, setI] = useState(0);

  useEffect(() => {
    if (open) setI(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((n) => Math.min(n + 1, STEPS.length - 1));
      if (e.key === "ArrowLeft") setI((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // STEPS is stable for the life of the component
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);

  const STEPS: Step[] = [
    {
      title: t("Connect your chat apps"),
      body: t(
        "Link your Instagram professional account, WhatsApp Business or WeChat ClawBot. BriefCheck only reads the chats you say yes to, and never sends a message for you."
      ),
      art: () => (
        <div className="space-y-1.5">
          {[
            ["IG", "bg-purple-700", "Instagram"],
            ["WA", "bg-green-700", "WhatsApp Business"],
            ["微信", "bg-emerald-600", "WeChat"],
          ].map(([badge, colour, name], n) => (
            <div key={name} className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-white px-2.5 py-2">
              <Pill className={`${colour} text-white`}>{badge}</Pill>
              <span className="flex-grow text-[12px] font-semibold">{name}</span>
              {n === 0 ? (
                <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-800">✓ {t("Connected")}</span>
              ) : (
                <span className="rounded-full bg-neutral-900 px-2.5 py-0.5 text-[10px] font-semibold text-white">{t("Connect")}</span>
              )}
            </div>
          ))}
        </div>
      ),
    },
    {
      title: t("Say yes to brand chats"),
      body: t(
        "New chats wait in your Inbox. Yes starts recording that collaboration; No means it is never read. Likely brands are marked so you can spot them."
      ),
      art: () => (
        <div className="rounded-xl border border-dashed border-neutral-400 bg-white px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Pill className="bg-purple-700 text-white">IG</Pill>
            <span className="flex-grow text-[12px] font-semibold">{t("{name} messaged you", { name: "glowbeauty.my" })}</span>
            <Pill className="bg-amber-100 text-amber-800">{t("Likely brand")}</Pill>
          </div>
          <p className="mt-1 text-[10px] text-neutral-600">{t("Business or creator account")} · 12k</p>
          <div className="mt-2 flex gap-1.5">
            <span className="flex-grow rounded-lg bg-neutral-900 py-1.5 text-center text-[11px] font-semibold text-white">{t("Yes, it's work")}</span>
            <span className="rounded-lg border border-neutral-300 px-3 py-1.5 text-[11px] font-semibold">{t("No")}</span>
          </div>
        </div>
      ),
    },
    {
      title: t("Every term, pulled from the chat"),
      body: t(
        "BriefCheck reads the chat and lists the fee, deliverables, deadline, revisions and usage rights — and shows what nobody has agreed yet."
      ),
      art: () => (
        <div className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white text-[11px]">
          {[
            [t("Fee"), "RM750", "bg-green-100 text-green-800", t("Agreed")],
            [t("Deliverable"), t("1 XHS post"), "bg-green-100 text-green-800", t("Agreed")],
            [t("Deadline"), "15 Dec", "bg-amber-100 text-amber-800", t("Open")],
            [t("Usage rights"), t("not mentioned"), "bg-red-100 text-red-700", t("Gap")],
          ].map(([k, v, c, s]) => (
            <div key={k} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="w-20 shrink-0 text-neutral-500">{k}</span>
              <span className="flex-grow font-semibold">{v}</span>
              <Pill className={c}>{s}</Pill>
            </div>
          ))}
        </div>
      ),
    },
    {
      title: t("Catch new asks before you reply"),
      body: t(
        "When a brand quietly adds work — raw files, an extra story, a longer usage period — it is flagged on the campaign, with what you did about it."
      ),
      art: () => (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5">
          <p className="text-[12px] font-semibold text-red-800">{t("New ask from the brand")}</p>
          <p className="mt-0.5 text-[11px] text-red-900">“{t("can include the raw files too?")}”</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {[t("Pushed back"), t("Re-priced"), t("Accepted")].map((b) => (
              <span key={b} className="rounded-full border border-red-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-red-800">
                {b}
              </span>
            ))}
          </div>
        </div>
      ),
    },
    {
      title: t("Know what's coming in"),
      body: t(
        "Tap “Mark as paid” when the brand pays. The Money tab shows what you received, what is agreed and what is still expected."
      ),
      art: () => (
        <div className="grid grid-cols-3 gap-1.5">
          {[
            [t("Received"), "RM1,500"],
            [t("Agreed"), "RM2,250"],
            [t("Expected"), "RM750"],
          ].map(([k, v], n) => (
            <div key={k} className={`rounded-xl bg-white px-2 py-2 ${n === 1 ? "border-2 border-neutral-900" : "border border-neutral-200"}`}>
              <span className="block text-[9px] font-semibold uppercase tracking-wide text-neutral-600">{k}</span>
              <span className="mt-1 block text-[14px] font-bold tabular-nums">{v}</span>
            </div>
          ))}
        </div>
      ),
    },
  ];

  if (!open) return null;
  const step = STEPS[i];
  const last = i === STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="w-full max-w-md rounded-t-2xl bg-[#FBFAF8] px-5 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-4 shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
            {t("How BriefCheck works")} · {i + 1}/{STEPS.length}
          </span>
          <button onClick={onClose} className="text-[12px] text-neutral-600 underline">
            {t("Skip")}
          </button>
        </div>

        <div className="mt-3 rounded-xl bg-neutral-100 p-3">{step.art()}</div>

        <h2 id="tour-title" className="mt-4 text-[18px] font-bold leading-snug">
          {step.title}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-700">{step.body}</p>

        <div className="mt-4 flex justify-center gap-1.5" aria-hidden="true">
          {STEPS.map((_, n) => (
            <span key={n} className={`h-1.5 rounded-full transition-all ${n === i ? "w-5 bg-neutral-900" : "w-1.5 bg-neutral-300"}`} />
          ))}
        </div>

        <div className="mt-4 flex gap-2">
          {i > 0 && (
            <button onClick={() => setI(i - 1)} className="rounded-xl border border-neutral-300 bg-white px-4 py-3 text-[13px] font-semibold">
              {t("Back")}
            </button>
          )}
          {last ? (
            <button
              onClick={() => {
                onClose();
                onConnect();
              }}
              className="flex-grow rounded-xl bg-neutral-900 py-3 text-[13px] font-semibold text-white"
            >
              {t("Connect my first app")}
            </button>
          ) : (
            <button onClick={() => setI(i + 1)} className="flex-grow rounded-xl bg-neutral-900 py-3 text-[13px] font-semibold text-white">
              {t("Next")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
