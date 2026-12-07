"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LangToggle, useLang } from "@/lib/i18n";
import { MAX_SCREENSHOTS, MAX_TOTAL_BASE64 } from "@/lib/screenshot";
import { shrinkImage } from "@/lib/shrinkImage";

export default function ImportPage() {
  const { t } = useLang();
  const router = useRouter();
  const [clientName, setClientName] = useState("");
  const [appSource, setAppSource] = useState<"whatsapp" | "paste" | "xiaohongshu" | "instagram">("whatsapp");
  const [creatorName, setCreatorName] = useState("");
  const [preview, setPreview] = useState<{ messageCount: number; senderNames: string[]; creatorCount: number; clientCount: number; warning: string | null } | null>(null);
  const [checkingNames, setCheckingNames] = useState(false);
  const [chatText, setChatText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readingShots, setReadingShots] = useState(false);
  const [shotFiles, setShotFiles] = useState<File[]>([]);

  function onShots(e: React.ChangeEvent<HTMLInputElement>) {
    // oldest first, so the chat is read top to bottom as she scrolled it
    setShotFiles(Array.from(e.target.files ?? []).sort((a, b) => a.lastModified - b.lastModified));
    setError(null);
  }

  const SAMPLE_CHAT = `12/01/26, 10:02 AM - Glow Brand: Hi! Love your content. We want 1 XHS video for our skincare launch, budget RM500, post by 12 Dec ok?
12/01/26, 10:15 AM - Me: ok can! 1 XHS video, RM500, post by 12 Dec
12/01/26, 10:16 AM - Glow Brand: Great, 2 rounds of revision included ya
12/01/26, 10:17 AM - Me: sure. payment by 20 Dec fine?
12/01/26, 10:18 AM - Glow Brand: yes can. payment 20 Dec
12/01/26, 10:20 AM - Glow Brand: Oh one more thing, we need the raw files too
12/01/26, 10:25 AM - Me: hmm raw files are extra, RM200
12/01/26, 10:26 AM - Glow Brand: ok can, RM200 for raw files confirmed`;

  function loadSample() {
    setClientName("Glow Brand (sample)");
    setCreatorName("Me");
    setChatText(SAMPLE_CHAT);
    setFileName(null);
    setError(null);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4_500_000) {
      setError(t("File too large — Vercel rejects uploads over 4.5 MB. Split the export."));
      return;
    }
    setError(null);
    setFileName(file.name);
    const text = await file.text();
    setChatText(text);
    setPreview(null);
    if (!clientName) {
      // a WhatsApp export is named "WhatsApp Chat with <contact>" — prefill the client name
      const m = file.name.match(/WhatsApp Chat with (.+?)(?:\.|$)/i);
      if (m) setClientName(m[1]);
    }
  }

  async function readScreenshots() {
    if (shotFiles.length === 0) {
      setError(t("Choose at least one screenshot first."));
      return;
    }
    if (shotFiles.length > MAX_SCREENSHOTS) {
      setError(t("Please send at most {n} screenshots at a time.", { n: MAX_SCREENSHOTS }));
      return;
    }
    setReadingShots(true);
    setError(null);
    try {
      // shrink in the browser so the whole request stays under the Vercel body limit
      const images = [];
      for (const file of shotFiles) {
        images.push(await shrinkImage(file));
      }
      const total = images.reduce((sum, img) => sum + img.data.length, 0);
      if (total > MAX_TOTAL_BASE64) {
        setError(t("These screenshots are too large together — please send fewer at a time."));
        return;
      }
      const res = await fetch("/api/import/screenshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images }),
      });
      const data = await res.json();
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(data.error);
      if (!data.transcript) {
        setError(t("No messages could be read from these screenshots."));
        return;
      }
      setChatText(data.transcript);
      setFileName(null);
      if (!creatorName) setCreatorName("Me");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReadingShots(false);
    }
  }

  async function runPreview() {
    if (!chatText.trim()) { setPreview(null); return; }
    setCheckingNames(true);
    try {
      const res = await fetch("/api/import/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatText, creatorName }),
      });
      const d = await res.json();
      if (res.ok) setPreview(d);
    } catch { /* preview is advisory only */ }
    finally { setCheckingNames(false); }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    // never extract on a one-sided chat: the AI cannot judge agreements
    // without both sides, and extraction costs real credits
    await runPreview();
    if (preview?.warning) {
      setBusy(false);
      setError(preview.warning);
      return;
    }
    try {
      const res = await fetch("/api/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientName, appSource, creatorName, chatText }),
      });
      const data = await res.json();
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(data.error);
      router.push(`/deal/${data.dealId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-dvh max-w-md bg-[#FBFAF8] px-4 pb-16">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-2.5 border-b border-neutral-200 bg-white px-4 py-3">
        <Link href="/" aria-label={t("Back to campaigns")} className="shrink-0 text-neutral-900">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </Link>
        <h1 className="flex-grow text-[15px] font-semibold">{t("Import a chat")}</h1>
        <LangToggle />
      </header>

      <p className="mt-4 text-sm text-neutral-700">
        {t("WhatsApp export (.txt), pasted text, or Xiaohongshu screenshots. Phone numbers, emails, IC numbers and bank details are auto-masked before the AI sees anything.")}
      </p>

      <div className="mt-6 space-y-4">
        <label className="block">
          <span className="text-sm font-medium">{t("Client / brand name")}</span>
          <input
            className="mt-1 w-full rounded-lg border p-3"
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder={t("e.g. GlowSkincare MY")}
          />
        </label>

        <label className="block">
          <span className="text-sm font-medium">{t("Where is this chat from?")}</span>
          <select
            className="mt-1 w-full rounded-lg border p-3"
            value={appSource}
            onChange={(e) => setAppSource(e.target.value as typeof appSource)}
          >
            <option value="whatsapp">{t("WhatsApp (export or paste)")}</option>
            <option value="paste">{t("Pasted text")}</option>
            <option value="xiaohongshu">{t("Xiaohongshu (screenshots)")}</option>
            <option value="instagram">{t("Instagram DM")}</option>
          </select>
        </label>

        <div>
          <label className="block">
            <span className="text-sm font-medium">{t("Your name in this chat")}</span>
            <input
              className="mt-1 w-full rounded-lg border p-3"
              value={creatorName}
              onChange={(e) => { setCreatorName(e.target.value); setPreview(null); }}
              onBlur={runPreview}
              placeholder={t("tap a name below, or type it exactly as it appears")}
            />
          </label>
          {checkingNames && <p className="mt-1 text-xs text-neutral-600">{t("Checking the chat…")}</p>}
          {preview && preview.senderNames.length > 0 && (
            <div className="mt-2">
              <p className="text-xs text-neutral-700">{t("Who is you? Tap your name:")}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                {preview.senderNames.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => { setCreatorName(n); setPreview(null); }}
                    className={`rounded-full border px-3 py-1 text-xs ${creatorName === n ? "border-neutral-900 bg-neutral-900 text-white" : "hover:bg-neutral-50"}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-neutral-600">
                {t("{n} of {total} messages are yours.", { n: preview.creatorCount, total: preview.messageCount })}
              </p>
            </div>
          )}
          {preview?.warning && (
            <p className="mt-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">{t(preview.warning)}</p>
          )}
        </div>

        {appSource === "xiaohongshu" ? (
          <div>
            <label className="block">
              <span className="text-sm font-medium">{t("Upload the chat screenshots")}</span>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={onShots}
                className="mt-1 w-full rounded-lg border border-dashed p-3 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-neutral-900 file:px-3 file:py-1.5 file:text-white"
              />
              {shotFiles.length > 0 && (
                <ol className="mt-1 list-decimal list-inside text-xs text-neutral-700">
                  {shotFiles.map((f) => (
                    <li key={f.name}>{f.name}</li>
                  ))}
                </ol>
              )}
            </label>
            <button
              onClick={readScreenshots}
              disabled={readingShots || busy}
              className="mt-3 w-full rounded-xl bg-neutral-900 p-3 text-sm font-semibold text-white disabled:opacity-40"
            >
              {readingShots ? t("Reading the screenshots…") : t("Read screenshots ({n} chosen)", { n: shotFiles.length })}
            </button>
          </div>
        ) : (
          <label className="block">
            <span className="text-sm font-medium">{t("Upload the export file (.txt)")}</span>
            <input
              type="file"
              accept=".txt,text/plain"
              onChange={onFile}
              className="mt-1 w-full rounded-lg border border-dashed p-3 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-neutral-900 file:px-3 file:py-1.5 file:text-white"
            />
            {fileName && <span className="mt-1 block text-xs text-green-700">{t("Loaded {name}", { name: fileName })}</span>}
          </label>
        )}

        <label className="block">
          <span className="text-sm font-medium">{t("Or paste the chat text")}</span>
          <textarea
            className="mt-1 h-40 w-full rounded-lg border p-3 font-mono text-xs"
            value={chatText}
            onChange={(e) => { setChatText(e.target.value); setFileName(null); }}
            placeholder={'12/28/25, 9:14 PM - Brand Manager: can you also do a Douyin video?'}
          />
          <span className="mt-1 block text-xs text-neutral-600">
            {appSource === "xiaohongshu"
              ? t("Check the text before importing: Me = you (right side), Client = the brand (left side).")
              : t("WhatsApp: Settings → Chats → Chat history → Export chat → Without media. Plain text without date lines also works — each line becomes one message.")}
          </span>
        </label>

        <button
          onClick={loadSample}
          className="w-full rounded-xl border-2 border-dashed border-blue-300 bg-blue-50 p-3 text-sm font-medium text-blue-800"
        >
          {t("Try it with a sample chat first")}
        </button>

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{t(error)}</p>}

        <button
          onClick={submit}
          disabled={busy || !clientName || !chatText}
          className="w-full rounded-xl bg-neutral-900 p-4 font-semibold text-white disabled:opacity-40"
        >
          {busy ? t("Reading the chat and building the ledger…") : t("Build the campaign ledger")}
        </button>
      </div>
    </main>
  );
}
