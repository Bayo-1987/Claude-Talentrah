-- Undo of 0288_feedback_card.sql. DELETES EVERY ANSWER the card has collected: take a copy first if they are wanted.
-- Run only after the code that reads the table is no longer deployed, or the account export and /admin/ratings will fail.
drop table if exists public.feedback_card_responses;
delete from public.feature_flags where key = 'feedback_card';
