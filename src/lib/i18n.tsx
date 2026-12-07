"use client";

/**
 * English / 中文 for the whole app. The English text is the key: t("Inbox")
 * looks it up in ZH and falls back to the English when a line has no
 * translation yet, so nothing ever shows blank. {name} placeholders are
 * filled from vars. The choice is kept in this browser; with no choice yet,
 * a Chinese browser or phone starts in 中文.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ZH } from "./i18n-zh";

export type Lang = "en" | "zh";
const KEY = "briefcheck.lang";

type Vars = Record<string, string | number>;
/** short "20 Oct", long "7 Dec 2026", dateTime "15 Nov 2026, 3:25 pm" */
export type DateStyle = "short" | "long" | "dateTime";
type Ctx = {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (en: string, vars?: Vars) => string;
  date: (value: string | number | Date, style?: DateStyle) => string;
};

const DATE_OPTS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  short: { day: "numeric", month: "short" },
  long: { day: "numeric", month: "short", year: "numeric" },
  dateTime: { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" },
};

/**
 * The one date format of the app: day before month in English (en-MY) and
 * the Chinese order in 中文 (zh-CN), never the US month/day/year. Times are
 * shown in Malaysia time, the zone the chats are read in. A bare calendar
 * date ("2026-10-20", e.g. a coverage gap) is shown as that date.
 */
export function formatDate(lang: Lang, value: string | number | Date, style: DateStyle = "short"): string {
  const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = dateOnly ? new Date(`${value}T00:00:00Z`) : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(lang === "zh" ? "zh-CN" : "en-MY", {
    ...DATE_OPTS[style],
    timeZone: dateOnly ? "UTC" : "Asia/Kuala_Lumpur",
  });
}

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function translate(lang: Lang, en: string, vars?: Vars): string {
  return fill(lang === "zh" ? ZH[en] ?? en : en, vars);
}

const LangContext = createContext<Ctx>({
  lang: "en",
  setLang: () => {},
  t: (en, vars) => fill(en, vars),
  date: (value, style) => formatDate("en", value, style),
});

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>("en");

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(KEY);
    } catch {
      // storage unavailable: follow the browser language
    }
    const start: Lang = saved === "zh" || saved === "en" ? saved : navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
    setLangState(start);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      window.localStorage.setItem(KEY, l);
    } catch {
      // the choice still holds until the page reloads
    }
  }, []);

  const t = useCallback((en: string, vars?: Vars) => translate(lang, en, vars), [lang]);
  const date = useCallback((value: string | number | Date, style?: DateStyle) => formatDate(lang, value, style), [lang]);

  return <LangContext.Provider value={{ lang, setLang, t, date }}>{children}</LangContext.Provider>;
}

export function useLang(): Ctx {
  return useContext(LangContext);
}

/** The EN / 中文 switch. */
export function LangToggle() {
  const { lang, setLang } = useLang();
  return (
    <div role="group" aria-label="Language / 语言" className="flex shrink-0 overflow-hidden rounded-full border border-neutral-300 text-[11px] font-semibold">
      {(["en", "zh"] as const).map((l) => (
        <button
          key={l}
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          className={`inline-flex min-h-11 min-w-11 items-center justify-center px-2 ${lang === l ? "bg-neutral-900 text-white" : "bg-white text-neutral-700"}`}
        >
          {l === "en" ? "EN" : "中文"}
        </button>
      ))}
    </div>
  );
}
