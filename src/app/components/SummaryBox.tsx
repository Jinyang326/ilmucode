"use client";

import TermHint, { TOPIC_KIND } from "./TermHint";
import { useLang } from "@/lib/i18n";

/**
 * The short summary of a conversation: two sentences, then one chip per deal
 * topic showing whether the chat mentions it yet. Usage rights that are not
 * mentioned are called out, since creators most often forget to ask.
 */

export type SummaryMentions = {
  fee: boolean;
  deliverables: boolean;
  deadline: boolean;
  usage_rights: boolean;
  payment: boolean;
  revisions: boolean;
};

const TOPICS: { key: keyof SummaryMentions; label: string }[] = [
  { key: "fee", label: "Fee" },
  { key: "deliverables", label: "Deliverables" },
  { key: "deadline", label: "Deadline" },
  { key: "usage_rights", label: "Usage rights" },
  { key: "payment", label: "Payment terms" },
  { key: "revisions", label: "Revisions" },
];

export default function SummaryBox({
  summary,
  mentions,
  agreed = [],
  open = [],
  compact = false,
}: {
  summary: string | null;
  mentions: SummaryMentions | null;
  agreed?: string[];
  open?: string[];
  compact?: boolean;
}) {
  const { t } = useLang();
  if (!summary) {
    return (
      <p className="mt-2 rounded-lg bg-neutral-100 px-2.5 py-2 text-[11px] text-neutral-700">
        {t("No summary yet.")}
      </p>
    );
  }
  return (
    <div className={`${compact ? "mt-2" : "mt-3"} rounded-lg bg-neutral-100 px-2.5 py-2`}>
      <p className="text-[13px] leading-snug text-neutral-900">{summary}</p>
      {(agreed.length > 0 || open.length > 0) && (
        <div className="mt-2 grid gap-2">
          {agreed.length > 0 && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-green-800">{t("Agreed")}</p>
              <ul className="mt-0.5 space-y-0.5">
                {agreed.map((a, i) => (
                  <li key={i} className="flex gap-1.5 text-[12px] leading-snug text-neutral-900">
                    <span className="text-green-700" aria-hidden="true">✓</span>
                    {a}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {open.length > 0 && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-amber-800">{t("Still open")}</p>
              <ul className="mt-0.5 space-y-0.5">
                {open.map((o, i) => (
                  <li key={i} className="flex gap-1.5 text-[12px] leading-snug text-neutral-900">
                    <span className="text-amber-700" aria-hidden="true">•</span>
                    {o}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {mentions && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {TOPICS.map(({ key, label }) => {
            const on = mentions[key] === true;
            const warn = !on && key === "usage_rights";
            return (
              <TermHint key={key} kind={TOPIC_KIND[key]}>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    on
                      ? "bg-neutral-900 text-white"
                      : warn
                        ? "border border-amber-400 bg-amber-50 text-amber-800"
                        : "border border-neutral-300 bg-white text-neutral-600"
                  }`}
                >
                  {on ? "✓ " : ""}
                  {t(label)}
                  {on ? "" : t(" · not mentioned")}
                </span>
              </TermHint>
            );
          })}
        </div>
      )}
    </div>
  );
}
