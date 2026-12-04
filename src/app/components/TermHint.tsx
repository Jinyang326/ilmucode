"use client";

import { useState, type ReactNode } from "react";
import { useLang } from "@/lib/i18n";

/**
 * What each deal term means, in plain words. Hover (desktop) or tap (phone)
 * a term name to see it; tap again or move away to close.
 */

export const TERM_MEANING: Record<string, { label: string; meaning: string }> = {
  fee: { label: "Fee", meaning: "The price for the work — how much the brand pays you." },
  deliverable: { label: "Deliverables", meaning: "What you will make, e.g. 1 Reel, 2 Stories, 1 TikTok video." },
  deadline: { label: "Deadline", meaning: "When the draft is due or when the content has to go live." },
  revisions: { label: "Revisions", meaning: "How many rounds of changes the brand can ask for." },
  usage_rights: {
    label: "Usage rights",
    meaning: "How long and where the brand may use your content, e.g. in ads or on their page for 3 months.",
  },
  payment_date: {
    label: "Payment terms",
    meaning: "When and how you get paid, e.g. 30 days after posting, or 50% upfront.",
  },
  other: { label: "Other", meaning: "Anything else agreed, like exclusivity or products sent to you." },
};

/** Summary topic keys → term kinds. */
export const TOPIC_KIND: Record<string, string> = {
  fee: "fee",
  deliverables: "deliverable",
  deadline: "deadline",
  usage_rights: "usage_rights",
  payment: "payment_date",
  revisions: "revisions",
};

export default function TermHint({ kind, children }: { kind: string; children: ReactNode }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const raw = TERM_MEANING[kind];
  if (!raw) return <>{children}</>;
  const info = { label: t(raw.label), meaning: t(raw.meaning) };
  return (
    <span className="relative inline-flex" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setOpen(false)}
        aria-expanded={open}
        aria-label={`${info.label}: ${info.meaning}`}
        className="inline-flex cursor-help items-center text-left"
      >
        {children}
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute left-0 top-full z-30 mt-1 w-56 max-w-[70vw] rounded-lg bg-neutral-900 px-2.5 py-2 text-[11px] font-normal normal-case leading-snug tracking-normal text-white shadow-lg"
        >
          <span className="block font-semibold">{info.label}</span>
          {info.meaning}
        </span>
      )}
    </span>
  );
}
