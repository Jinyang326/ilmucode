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
  compact = false,
}: {
  summary: string | null;
  mentions: SummaryMentions | null;
  compact?: boolean;
}) {
  if (!summary) {
    return (
      <p className="mt-2 rounded-lg bg-neutral-100 px-2.5 py-2 text-[11px] text-neutral-700">
        No summary yet.
      </p>
    );
  }
  return (
    <div className={`${compact ? "mt-2" : "mt-3"} rounded-lg bg-neutral-100 px-2.5 py-2`}>
      <p className="text-[12px] leading-snug text-neutral-800">{summary}</p>
      {mentions && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {TOPICS.map(({ key, label }) => {
            const on = mentions[key] === true;
            const warn = !on && key === "usage_rights";
            return (
              <span
                key={key}
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  on
                    ? "bg-neutral-900 text-white"
                    : warn
                      ? "border border-amber-400 bg-amber-50 text-amber-800"
                      : "border border-neutral-300 bg-white text-neutral-600"
                }`}
              >
                {on ? "✓ " : ""}
                {label}
                {on ? "" : " · not mentioned"}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
