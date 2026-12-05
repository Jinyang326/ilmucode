-- 0011: how much was actually paid, next to when (0006).
-- Run once in the Supabase SQL editor after 0010.
--
-- Set by "Mark RM… as paid" on the ledger: the server computes the campaign's
-- latest price (total, or amount) at that moment and stores it here, so the
-- Money tab can count Received even when the fee is edited or re-negotiated
-- later. "Undo" clears it together with paid_at.

alter table deals add column if not exists paid_amount numeric;
