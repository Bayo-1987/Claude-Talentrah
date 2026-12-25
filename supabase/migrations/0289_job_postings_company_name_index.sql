-- 0289 — JOBS-COMPANY-INDEX: an index for the job page's read of a company's other open postings.
--
-- ADDITIVE ONLY. One index on public.job_postings. No column, row, function, policy or grant changes, and no code change: the
-- query (`siblingPostingsFor`: company_name, status = 'open', id <>, limit 300) is as before.
--
-- ── WHY PLAIN, NOT `WHERE status = 'open'` ────────────────────────────────────────────────────────────────────────────────
-- PostgREST sends `status` as a parameter, so a generic plan cannot prove a partial index's predicate and reads the whole table.
-- Under row level security `status = …` is not an index condition either (the enum comparison is not leakproof); `company_name = …`
-- is, so company_name alone is what the index needs. Most rows are open, so a predicate would have saved little.
--
-- ── HOW IT IS APPLIED ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- CONCURRENTLY, so inserts and updates (the ingest job) keep running during the build. It CANNOT run inside a transaction:
--   * local and CI: the Supabase CLI (2.117.0) runs this file as it stands, and records the ledger row;
--   * preview and production: run the one statement BY ITSELF, outside the one-transaction apply package, then check that
--     the index is valid, then write the ledger row. A query string holding a second statement (a BEGIN, or a SET) is refused.
--   * check:    select indisvalid, indisready from pg_index where indexrelid = to_regclass('public.job_postings_company_name_idx');
--   * a build that fails or is cancelled leaves an INVALID index of this name: drop it with the rollback file, then run again.
-- There is deliberately no IF NOT EXISTS: it would skip that INVALID index and report success.

create index concurrently job_postings_company_name_idx on public.job_postings (company_name);
