"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ImportPage() {
  const router = useRouter();
  const [clientName, setClientName] = useState("");
  const [appSource, setAppSource] = useState<"whatsapp" | "paste" | "xiaohongshu" | "instagram">("whatsapp");
  const [creatorName, setCreatorName] = useState("");
  const [chatText, setChatText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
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
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-10">
      <h1 className="text-2xl font-bold">Import a chat</h1>
      <p className="mt-1 text-sm text-neutral-500">
        WhatsApp export (.txt), pasted text, or Xiaohongshu screenshots. Phone numbers, emails,
        IC numbers and bank details are auto-masked before the AI sees anything.
      </p>

      <div className="mt-6 space-y-4">
        <label className="block">
          <span className="text-sm font-medium">Client / brand name</span>
          <input
            className="mt-1 w-full rounded-lg border p-3"
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder="e.g. GlowSkincare MY"
          />
        </label>

        <label className="block">
          <span className="text-sm font-medium">Where is this chat from?</span>
          <select
            className="mt-1 w-full rounded-lg border p-3"
            value={appSource}
            onChange={(e) => setAppSource(e.target.value as typeof appSource)}
          >
            <option value="whatsapp">WhatsApp (export or paste)</option>
            <option value="paste">Pasted text</option>
            <option value="xiaohongshu">Xiaohongshu (screenshots)</option>
            <option value="instagram">Instagram DM</option>
          </select>
        </label>

        <label className="block">
          <span className="text-sm font-medium">Your WhatsApp / chat display name</span>
          <input
            className="mt-1 w-full rounded-lg border p-3"
            value={creatorName}
            onChange={(e) => setCreatorName(e.target.value)}
            placeholder="so we can tell your messages from the client's"
          />
        </label>

        <label className="block">
          <span className="text-sm font-medium">Chat text</span>
          <textarea
            className="mt-1 h-48 w-full rounded-lg border p-3 font-mono text-xs"
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            placeholder={'12/28/25, 9:14 PM - Brand Manager: can you also do a Douyin video?'}
          />
          <span className="mt-1 block text-xs text-neutral-400">
            {appSource === "xiaohongshu"
              ? "Screenshot upload: paste the OCR text here for now; image import comes next."
              : "WhatsApp: Settings → Chats → Chat history → Export chat → Without media."}
          </span>
        </label>

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}

        <button
          onClick={submit}
          disabled={busy || !clientName || !chatText}
          className="w-full rounded-xl bg-neutral-900 p-4 font-semibold text-white disabled:opacity-40"
        >
          {busy ? "Reading the chat and building the ledger…" : "Build the deal ledger"}
        </button>
      </div>
    </main>
  );
}
