/**
 * Sample campaigns a new account can add in one tap from the Get started tab,
 * so anyone (a judge, a creator trying BriefCheck) sees every feature with
 * content: the ledger, the latest price and its history, the summary, gaps,
 * edits, Mark as paid and the Money tab. Made-up chats; every name ends in
 * "(sample)". Each goes through the normal import route, so the AI reads it.
 */
export type SampleCampaign = { name: string; about: string; chat: string };

export const SAMPLE_CREATOR = "Mei";

export const SAMPLE_CAMPAIGNS: SampleCampaign[] = [
  {
    name: "Lumi Glow (sample)",
    about: "a skincare reel, the price talked down from RM500 to RM450, English and Chinese",
    chat: [
      "01/12/2026, 10:02 - Aina Lumi: Hi Mei! Love your skincare reels. 1 IG reel for our new serum, RM300 can?",
      "01/12/2026, 10:15 - Mei: Hi Aina, thanks ya. My rate is RM500 for a reel",
      "01/12/2026, 10:40 - Aina Lumi: budget tight la, RM450 final?",
      "01/12/2026, 11:05 - Mei: ok can, RM450",
      "01/12/2026, 11:20 - Aina Lumi: Nice! Post by 15 Dec ya. 可以先给我们看草稿吗？1 round of revision",
      "01/12/2026, 11:32 - Mei: 可以，1次修改。Payment bila?",
      "01/12/2026, 11:45 - Aina Lumi: Payment within 14 days after posting, bank transfer",
      "01/12/2026, 11:50 - Mei: ok noted",
    ].join("\n"),
  },
  {
    name: "Kopi Kaw Raya (sample)",
    about: "2 TikTok videos for RM1,500, in Malay, ready to mark as paid",
    chat: [
      "10/11/2026, 09:30 - Farid Kopi Kaw: Salam Mei, nak buat 2 TikTok video untuk Raya blend kami. Bajet RM1,500 untuk dua-dua, boleh?",
      "10/11/2026, 09:48 - Mei: Boleh, RM1,500 untuk 2 video",
      "10/11/2026, 10:05 - Farid Kopi Kaw: Terima kasih! Post sebelum 25 Nov ya",
      "10/11/2026, 10:12 - Mei: ok setuju",
    ].join("\n"),
  },
  {
    name: "Teh Tarik Co (sample)",
    about: "an Instagram reel with the fee still open and two long gaps in the chat",
    chat: [
      "20/10/2026, 10:02 - Hana Teh Tarik: Would you do 1 Instagram reel? Budget RM500.",
      "20/10/2026, 10:15 - Mei: For 1 reel my rate is RM800.",
      "15/11/2026, 15:25 - Hana Teh Tarik: Payment within 14 days after posting.",
      "05/12/2026, 09:10 - Hana Teh Tarik: Can we also get the raw files?",
    ].join("\n"),
  },
];

/** The samples not yet in the account, matched by campaign name (case and spacing ignored). */
export function samplesToAdd(existingNames: string[], samples: SampleCampaign[] = SAMPLE_CAMPAIGNS): SampleCampaign[] {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const have = new Set(existingNames.map(norm));
  return samples.filter((s) => !have.has(norm(s.name)));
}
