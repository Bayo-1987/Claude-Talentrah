-- 0292: screening results are written only by the database.
--
-- applications.screening_passed is computed by submit_screening_answers (0171, 0175), a SECURITY DEFINER function. The API roles hold neither INSERT nor UPDATE on that
-- one column; every other write a signed-in user has on the table is exactly as before.
--
-- A table-level grant covers every column and overrides a column-level revoke, so the table grant is removed and each other column is granted by name (0030's order).
-- A COLUMN ADDED LATER gets no INSERT or UPDATE for signed-in users until its own migration says so:
--     grant insert (<column>), update (<column>) on public.applications to authenticated;
-- tests/rls/application-screening-result-grants.test.ts fails when that line is missing.
--
-- anon already holds no INSERT or UPDATE here (0229); it is named below so that stays true wherever this runs.
-- Privileges only: no row is read or changed, and no policy, function or trigger changes. Run the whole file in one transaction.

revoke insert, update on table public.applications from public, anon, authenticated;

grant insert (id, user_id, job_posting_id, resume_id, cover_letter_id, stage, source, applied_at, notes, created_at, updated_at, manual_job_snapshot, resume_snapshot, cover_letter_snapshot)
  on table public.applications to authenticated;

grant update (id, user_id, job_posting_id, resume_id, cover_letter_id, stage, source, applied_at, notes, created_at, updated_at, manual_job_snapshot, resume_snapshot, cover_letter_snapshot)
  on table public.applications to authenticated;
