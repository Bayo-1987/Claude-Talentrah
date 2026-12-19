-- Rollback of 0287: removes the coverage marker table, the four triggers, their functions and the two stamp columns.
-- Safe at any time: nothing else reads these objects once the code that uses them is reverted, and `match_scores` is a recomputable cache.
-- Revert the code FIRST (the refresh job reads match_score_coverage and both stamp columns), then run this. Idempotent.
set local lock_timeout = '3s';

drop trigger if exists organizations_stamp_posting_eligibility on public.organizations;
drop function if exists public.organizations_stamp_posting_eligibility();

drop trigger if exists job_postings_stamp_score_inputs_update on public.job_postings;
drop trigger if exists job_postings_stamp_score_inputs_insert on public.job_postings;
drop function if exists public.job_postings_stamp_score_inputs();
alter table public.job_postings drop column if exists score_inputs_changed_at;

drop trigger if exists resumes_stamp_content_changed on public.resumes;
drop function if exists public.resumes_stamp_content_changed();
alter table public.resumes drop column if exists content_changed_at;

drop table if exists public.match_score_coverage;
