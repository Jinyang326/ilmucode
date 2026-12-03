-- 0006: when the brand actually paid a campaign.
-- Run once in the Supabase SQL editor after 0005.
--
-- Set by "Mark as paid" on the ledger; feeds "Received last month" and its
-- chart on the home page's Money tab. Null = not paid yet.

alter table deals add column if not exists paid_at timestamptz;
