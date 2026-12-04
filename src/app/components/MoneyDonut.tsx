"use client";

import { useState } from "react";
import { useLang } from "@/lib/i18n";

/**
 * One donut: how a money total splits across campaigns. Each campaign keeps
 * its colour on every view (colour follows the campaign, never its rank);
 * campaigns past the eighth colour fold into "Other". The legend is the
 * table view: every campaign with its amount and share. Hover or focus a
 * segment (or a legend row) to show it in the middle. 2px surface gaps
 * between segments.
 */

export type DonutSlice = { key: string; label: string; amount: number; colour: string; note?: string };

const SIZE = 168;
const STROKE = 26;
const R = (SIZE - STROKE) / 2;
const C = 2 * Math.PI * R;
const GAP = 2;

function rm(n: number) {
  return "RM" + (Number.isInteger(n) ? n.toLocaleString() : n.toFixed(2));
}

export default function MoneyDonut({
  title,
  slices,
  empty,
}: {
  title: string;
  slices: DonutSlice[];
  empty: string;
}) {
  const { t } = useLang();
  const [active, setActive] = useState<string | null>(null);
  const shown = slices.filter((s) => s.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = shown.reduce((s, x) => s + x.amount, 0);
  const activeSlice = shown.find((s) => s.key === active) ?? null;

  let offset = 0;
  const arcs = shown.map((s) => {
    const len = (s.amount / total) * C;
    const gap = shown.length > 1 ? GAP : 0;
    const arc = { ...s, dash: Math.max(len - gap, 0.5), offset };
    offset += len;
    return arc;
  });

  return (
    <div className="rounded-xl border border-neutral-200 bg-white px-4 py-4">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-700">{title}</p>

      {total === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-neutral-300 px-3 py-6 text-center text-[11px] leading-snug text-neutral-600">
          {empty}
        </p>
      ) : (
        <>
          <div className="relative mx-auto mt-3" style={{ width: SIZE, height: SIZE }}>
            <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={title}>
              {arcs.map((a) => (
                <circle
                  key={a.key}
                  cx={SIZE / 2}
                  cy={SIZE / 2}
                  r={R}
                  fill="none"
                  stroke={a.colour}
                  strokeWidth={active === a.key ? STROKE + 4 : STROKE}
                  strokeDasharray={`${a.dash} ${C - a.dash}`}
                  strokeDashoffset={-a.offset}
                  transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
                  opacity={active && active !== a.key ? 0.35 : 1}
                  tabIndex={0}
                  onMouseEnter={() => setActive(a.key)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(a.key)}
                  onBlur={() => setActive(null)}
                  className="cursor-pointer outline-none transition-[stroke-width,opacity] duration-150"
                >
                  <title>{`${a.label}: ${rm(a.amount)}`}</title>
                </circle>
              ))}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              <span className="max-w-full truncate text-[10px] font-semibold uppercase tracking-wide text-neutral-700">
                {activeSlice ? activeSlice.label : t("Total")}
              </span>
              <span className="mt-0.5 text-[18px] font-bold tabular-nums text-neutral-900">
                {rm(activeSlice ? activeSlice.amount : total)}
              </span>
              {activeSlice && (
                <span className="text-[10px] tabular-nums text-neutral-700">
                  {Math.round((activeSlice.amount / total) * 100)}%
                </span>
              )}
            </div>
          </div>

          <ul className="mt-3 divide-y divide-neutral-100">
            {shown.map((s) => (
              <li
                key={s.key}
                onMouseEnter={() => setActive(s.key)}
                onMouseLeave={() => setActive(null)}
                className={`flex items-center gap-2 py-1.5 text-[12px] ${active === s.key ? "bg-neutral-50" : ""}`}
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.colour }} aria-hidden="true" />
                <span className="min-w-0 flex-grow">
                  <span className="block truncate font-medium text-neutral-800">{s.label}</span>
                  {s.note && <span className="block text-[10px] text-neutral-600">{s.note}</span>}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-neutral-700">
                  {Math.round((s.amount / total) * 100)}%
                </span>
                <span className="w-20 shrink-0 text-right font-semibold tabular-nums text-neutral-900">{rm(s.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
