-- Undo of 0289_job_postings_company_name_index.sql. Drops one index; no data is touched. Also the way to remove the INVALID index
-- a failed build leaves behind. CONCURRENTLY cannot run inside a transaction: run this one statement by itself.
drop index concurrently if exists public.job_postings_company_name_idx;
