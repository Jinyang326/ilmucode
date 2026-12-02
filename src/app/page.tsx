"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Inbox from "./components/Inbox";

type Deal = { id: string; client_name: string; app_source: string; created_at: string; is_demo: boolean };

export default function Home() {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [demoDeal, setDemoDeal] = useState<Deal | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/deals")
      .then((r) => r.json())
      .then((d) => {
        setDeals((d.deals ?? []).filter((x: Deal) => !x.is_demo));
        setDemoDeal((d.deals ?? []).find((x: Deal) => x.is_demo) ?? null);
        setSignedIn(Boolean(d.signedIn));
      })
      .catch(() => {});
  }, []);

  async function signOut() {
    await supabaseBrowser().auth.signOut();
    window.location.reload();
  }

  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-10">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">BriefCheck</h1>
        {signedIn === true && (
          <button onClick={signOut} className="text-sm text-neutral-500 underline">Sign out</button>
        )}
        {signedIn === false && (
          <Link href="/login" className="text-sm text-neutral-900 underline">Sign in</Link>
        )}
      </div>
      <p className="mt-1 text-sm text-neutral-500">
        No contract? Your chat IS the contract.
      </p>

      {demoDeal && (
        <Link
          href={`/deal/${demoDeal.id}`}
          className="mt-6 block rounded-xl border border-blue-200 bg-blue-50 p-4"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold">Try the demo deal</span>
            <span className="rounded bg-blue-600 px-2 py-0.5 text-xs text-white">SAMPLE DATA</span>
          </div>
          <p className="mt-1 text-xs text-neutral-500">No login needed — labelled sample deal.</p>
        </Link>
      )}

      <Inbox signedIn={signedIn === true} />

      <section className="mt-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Your deals</h2>
          <Link
            href={signedIn === false ? "/login" : "/import"}
            className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white"
          >
            + Import chat
          </Link>
        </div>
        <ul className="mt-3 space-y-2">
          {deals.map((d) => (
            <li key={d.id}>
              <Link href={`/deal/${d.id}`} className="block rounded-xl border p-4">
                <div className="flex justify-between">
                  <span className="font-medium">{d.client_name}</span>
                  <span className="text-xs uppercase text-neutral-400">{d.app_source}</span>
                </div>
              </Link>
            </li>
          ))}
          {deals.length === 0 && (
            <li className="rounded-xl border border-dashed p-6 text-center text-sm text-neutral-400">
              No deals yet. Import a WhatsApp export, paste text, or upload screenshots.
            </li>
          )}
        </ul>
      </section>
    </main>
  );
}
