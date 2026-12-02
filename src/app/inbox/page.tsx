"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

type Deal = { id: string; client_name: string; app_source: string; created_at: string; is_demo: boolean };

/**
 * An item waiting in the inbox. Two kinds:
 *  - "consent": a conversation we have NOT read. Only metadata is known
 *    (who wrote, whether you follow each other), because the API lists
 *    conversations separately from their messages. She says yes before any
 *    content is fetched.
 *  - "assign": messages already brought in, waiting to be filed under a campaign.
 */
type ConsentItem = {
  kind: "consent";
  id: string;
  app: string;
  handle: string;
  reason: string;
};

type AssignItem = {
  kind: "assign";
  id: string;
  app: string;
  from: string;
  count: number;
  when: string;
  preview: string[];
};

type Item = ConsentItem | AssignItem;

/** Shown only with ?sample=1, so the layout can be reviewed before the API exists. */
const SAMPLE_ITEMS: Item[] = [
  {
    kind: "consent",
    id: "s1",
    app: "IG",
    handle: "letsgo_5678",
    reason: "You don't follow each other",
  },
  {
    kind: "assign",
    id: "s2",
    app: "WA",
    from: "Xiao Xuan",
    count: 4,
    when: "14:20",
    preview: ["你需要多少天呢", "两天可以吗", "可以的"],
  },
  {
    kind: "assign",
    id: "s3",
    app: "XHS",
    from: "Screenshot",
    count: 1,
    when: "yesterday 19:46",
    preview: [],
  },
];

const APP_COLOUR: Record<string, string> = {
  WA: "bg-green-700",
  IG: "bg-purple-700",
  XHS: "bg-red-700",
};

function InboxBody() {
  const sample = useSearchParams().get("sample") === "1";
  const [deals, setDeals] = useState<Deal[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [choice, setChoice] = useState<string>("new");

  useEffect(() => {
    // the campaign picker is real even while the items are not
    fetch("/api/deals")
      .then((r) => r.json())
      .then((d) => setDeals((d.deals ?? []).filter((x: Deal) => !x.is_demo)))
      .catch(() => {});
  }, []);

  const items: Item[] = sample ? SAMPLE_ITEMS : [];

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-16">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2.5 border-b border-neutral-200 bg-white px-4 py-3">
        <Link href="/" aria-label="Back to campaigns" className="shrink-0 text-neutral-900">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </Link>
        <h1 className="flex-grow text-[15px] font-semibold">Inbox</h1>
        {items.length > 0 && (
          <span className="rounded-full bg-amber-700 px-2 py-0.5 text-[11px] font-bold text-white">{items.length}</span>
        )}
      </header>

      <p className="mt-3 text-[11px] leading-snug text-neutral-500">
        Messages forwarded in from each app land here. Filing them under the right campaign is what lets
        BriefCheck read one deal across WhatsApp, Instagram and Xiaohongshu together.
      </p>

      {sample && (
        <p className="mt-2 rounded bg-blue-50 px-2.5 py-1.5 text-[11px] leading-snug text-blue-800">
          Sample items — these are made up, to show the layout. Nothing real arrives until the inbox API exists.
        </p>
      )}

      <div className="mt-3 space-y-2">
        {items.map((item) =>
          item.kind === "consent" ? (
            <div key={item.id} className="rounded-xl border border-dashed border-neutral-400 bg-white px-3 py-3">
              <div className="flex items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                  {item.app}
                </span>
                <span className="text-[13px] font-semibold">{item.handle} messaged you</span>
              </div>
              <p className="mt-0.5 text-[11px] text-neutral-500">{item.reason}</p>
              <p className="mt-2 text-[13px] font-semibold">Is this a brand conversation?</p>
              <p className="mt-0.5 text-[11px] leading-snug text-neutral-500">
                We have not read this conversation. Say no and we never will.
              </p>
              <div className="mt-2.5 flex gap-2">
                <button className="flex-grow rounded-lg bg-neutral-900 px-3 py-2 text-[12px] font-semibold text-white">
                  Yes, start recording
                </button>
                <button className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[12px] font-semibold text-neutral-600">
                  No
                </button>
              </div>
            </div>
          ) : open === item.id ? (
            <div key={item.id} className="rounded-xl border border-neutral-900 bg-white px-3 py-3">
              <div className="flex items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                  {item.app}
                </span>
                <span className="text-[13px] font-semibold">{item.from}</span>
                <span className="flex-grow text-[11px] text-neutral-500">
                  {item.count} message{item.count === 1 ? "" : "s"} · {item.when}
                </span>
              </div>
              {item.preview.length > 0 && (
                <div className="mt-2 rounded-lg bg-neutral-100 px-2.5 py-2 text-[11px] leading-relaxed text-neutral-600">
                  {item.preview.map((line, i) => <p key={i}>{line}</p>)}
                </div>
              )}

              <p className="mt-3 text-[12px] font-semibold">Which campaign?</p>
              <div className="mt-1.5 space-y-1.5">
                {deals.map((d) => (
                  <label
                    key={d.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      choice === d.id ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-neutral-200"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`campaign-${item.id}`}
                      checked={choice === d.id}
                      onChange={() => setChoice(d.id)}
                      className="accent-neutral-900"
                    />
                    <span className="min-w-0 flex-grow truncate text-[12px] font-medium">{d.client_name}</span>
                    <span className="shrink-0 text-[9px] font-bold uppercase text-neutral-400">{d.app_source}</span>
                  </label>
                ))}
                <label
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                    choice === "new" ? "border-[1.5px] border-neutral-900 bg-[#FBFAF8]" : "border border-dashed border-neutral-400"
                  }`}
                >
                  <input
                    type="radio"
                    name={`campaign-${item.id}`}
                    checked={choice === "new"}
                    onChange={() => setChoice("new")}
                    className="accent-neutral-900"
                  />
                  <span className="text-[12px] font-medium text-neutral-600">Start a new campaign</span>
                </label>
                {deals.length === 0 && (
                  <p className="text-[11px] text-neutral-400">
                    No campaigns yet — this will file into a new one.
                  </p>
                )}
              </div>

              <button
                disabled
                title="Needs the inbox API"
                className="mt-3 w-full rounded-lg bg-neutral-900 px-3 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
              >
                File it
              </button>
            </div>
          ) : (
            <button
              key={item.id}
              onClick={() => setOpen(item.id)}
              className="flex w-full items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-left"
            >
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase text-white ${APP_COLOUR[item.app] ?? "bg-neutral-700"}`}>
                {item.app}
              </span>
              <span className="min-w-0 flex-grow">
                <span className="block truncate text-[13px] font-semibold">
                  {item.from} · {item.count} message{item.count === 1 ? "" : "s"}
                </span>
                <span className="block text-[11px] text-neutral-500">{item.when} · not filed yet</span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9A9A94" strokeWidth="2" className="shrink-0" aria-hidden="true">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          )
        )}

        {items.length === 0 && (
          <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center">
            <p className="text-[12px] text-neutral-400">Nothing waiting.</p>
            <p className="mt-1 text-[11px] leading-snug text-neutral-400">
              The inbox API is not built yet, so nothing arrives here on its own.
            </p>
            <Link href="/inbox?sample=1" className="mt-2 inline-block text-[11px] font-medium text-neutral-900 underline">
              See what it looks like
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md p-6 text-neutral-400">Loading…</main>}>
      <InboxBody />
    </Suspense>
  );
}
