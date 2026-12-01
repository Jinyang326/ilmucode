/**
 * Seed the demo deal with labelled sample data. Run: node scripts/seed-demo.mjs
 * Requires SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL in .env.local.
 * The demo deal opens without login and is labelled SAMPLE DATA in the UI.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";

function loadEnv() {
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch {}
}

loadEnv();
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const chat = [
  { sender: "client", at: "2026-11-18T10:02:00", body: "Hi! Love your content. We want 1 XHS video for GlowSkincare, budget RM500, post by 5 Dec ok?" },
  { sender: "creator", at: "2026-11-18T10:14:00", body: "ok can! 1 XHS video, RM500, post by Fri 5 Dec 😊" },
  { sender: "client", at: "2026-11-18T10:15:00", body: "Great! Include 2 rounds of revision ya" },
  { sender: "creator", at: "2026-11-20T09:30:00", body: "sure, 2 revisions included. payment by 12 Dec fine?" },
  { sender: "client", at: "2026-11-20T09:31:00", body: "yes can. payment 12 Dec" },
  { sender: "client", at: "2026-11-28T15:40:00", body: "One more thing — can add one Douyin video? Thursday can?" },
];

const terms = [
  { kind: "deliverable", description: "1 Xiaohongshu video for GlowSkincare", quote: "We want 1 XHS video", status: "agreed", amount: null, idx: 0 },
  { kind: "fee", description: "RM500 for the XHS video", quote: "budget RM500", status: "agreed", amount: 500, idx: 0 },
  { kind: "deadline", description: "Post by Friday 5 December", quote: "post by 5 Dec", status: "agreed", amount: null, idx: 0 },
  { kind: "revisions", description: "2 rounds of revision included", quote: "2 rounds of revision", status: "agreed", amount: null, idx: 2 },
  { kind: "payment_date", description: "Payment on 12 December", quote: "payment 12 Dec", status: "agreed", amount: null, idx: 4 },
  { kind: "deliverable", description: "1 extra Douyin video (client asked, creator has not agreed)", quote: "can add one Douyin video", status: "proposed", amount: null, idx: 5 },
];

const { data: deal, error } = await db
  .from("deals")
  .insert({ client_name: "GlowSkincare MY (SAMPLE)", app_source: "whatsapp", is_demo: true })
  .select()
  .single();
if (error) throw error;

const { data: msgs, error: msgErr } = await db
  .from("messages")
  .insert(chat.map((c) => ({ deal_id: deal.id, sender: c.sender, sent_at: c.at, body: c.body })))
  .select("id");
if (msgErr) throw msgErr;

const { error: termErr } = await db
  .from("terms")
  .insert(terms.map((t) => ({
    deal_id: deal.id,
    kind: t.kind,
    description: t.description,
    quote: t.quote,
    source_message_id: msgs[t.idx].id,
    status: t.status,
    amount: t.amount,
    updated_by: "ai",
  })));
if (termErr) throw termErr;

const { error: rcErr } = await db.from("rate_cards").insert([
  { deal_id: deal.id, item: "XHS video", amount: 500 },
  { deal_id: deal.id, item: "Douyin video", amount: 650 },
  { deal_id: deal.id, item: "raw files", amount: 200 },
]);
if (rcErr) throw rcErr;

console.log("demo deal seeded:", deal.id);
