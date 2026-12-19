-- 0287 — MATCH-SCORES-FLOOR-1 part 1: the "scored through" coverage marker (form B) and the three stamps it compares against.
--
-- ADDITIVE ONLY. It adds one table, two timestamp columns and four triggers. It changes no existing row, rewrites no table
-- (both columns carry a constant default, which Postgres stores without rewriting) and deletes nothing. The owner applies it
-- BEFORE the code that reads it merges; with the code absent it is inert.
--
-- ── WHAT IT IS FOR ────────────────────────────────────────────────────────────────────────────────────────────────────────
--
-- Scores under the floor (60, src/lib/match-tier.ts) are no longer stored. The refresh job treats "no row" as "never scored",
-- so without a marker it would recompute every one of those pairs on every run. This table records, per user, how far the
-- refresh has evaluated: a pair with no row is skipped when the user's marker is current and nothing about the posting has
-- changed since. Everything the marker is compared against is a TIMESTAMP COMPARISON; no per-user row is ever mass-updated.
--
--   match_score_coverage   one row per user who holds a base resume. scored_through is the run's snapshot time (taken before the
--                          board was read, minus a safety margin set by the code); resume_id / resume_stamp say which base resume,
--                          at which content, the evaluation used; scoring_version is the code's version of "how a score is made"
--                          (formula version and floor together), so changing either resets everyone.
--   job_postings.score_inputs_changed_at
--                          the last time something the SCORE or the ELIGIBILITY of a posting depends on really changed.
--   resumes.content_changed_at
--                          the last time a resume's CONTENT really changed. resumes.updated_at is NOT that: it is set by application
--                          code, and api/tailoring/accept-additions rewrites structured_content without setting it.
--
-- ── WHEN A STAMP MOVES (every one is IS DISTINCT FROM, so an update that touches only last_checked_at moves nothing) ──────
--
--   job_postings   INSERT: always (a value supplied by a client is overwritten, so a posting cannot be backdated past the marker).
--                  UPDATE, only when one of these really changed:
--                    title, structured_jd, seniority      what the score is computed from (the title since A2's role-family check)
--                    posted_at, unlisted_at, admin_review_decision
--                                                         whether the refresh board lists it
--                    status becoming 'open'               a reopened posting is newly eligible
--                    superseded_at becoming null          a duplicate un-superseded is newly eligible
--                  The close sweeps (status -> closed) do not fire it, so they pay nothing for this migration.
--   organizations  verified becoming true: the organisation's open postings become eligible without any posting changing, so their
--                  stamps move (one UPDATE bounded to that organisation's open postings, not a per-user write).
--   resumes        INSERT: always. UPDATE: only when structured_content really changed. Any value a client supplies is overwritten.
--
-- A stamp is written by a trigger only. Neither new column is in any column grant for `authenticated`, and the INSERT-time trigger
-- overrides a client-supplied value, so a signed-in user cannot move a stamp.
--
-- ── THE MARKER TABLE IS SERVICE-ROLE ONLY ─────────────────────────────────────────────────────────────────────────────────
--
-- Supabase grants ALL on every table to `authenticated` by default (CLAUDE.md), so access is revoked explicitly and row level
-- security is on with no policy: a signed-in user, and a signed-out visitor, can neither read nor write it. Only the refresh job,
-- through the service role, does.
--
-- STARTING VALUE. No rows. Every user is therefore "not covered" on the first run after the code merges: the run evaluates every
-- eligible pair once (writing only scores at or above the floor, plus protected pairs), then stamps the user. That first pass is
-- resumable per user and stops at the deadline the 16:00 route now passes.

create table public.match_score_coverage (
  user_id         uuid primary key references public.profiles (id) on delete cascade,
  scored_through  timestamptz not null,
  resume_id       uuid not null,
  resume_stamp    timestamptz not null,
  scoring_version integer not null,
  updated_at      timestamptz not null default now()
);

comment on table public.match_score_coverage is
  'MATCH-SCORES-FLOOR-1 (0287). One row per user: how far the match-score refresh has evaluated postings for them. Service role only; read and written by src/lib/matching/refresh-job.ts.';

alter table public.match_score_coverage enable row level security;
revoke all on public.match_score_coverage from anon, authenticated;
grant select, insert, update, delete on public.match_score_coverage to service_role;

-- ── job_postings: the posting-side stamp ──────────────────────────────────────────────────────────────────────────────────

alter table public.job_postings
  add column if not exists score_inputs_changed_at timestamptz not null default now();

comment on column public.job_postings.score_inputs_changed_at is
  'Trigger-set (0287). Last real change to what a score or the refresh board depends on. Compared with match_score_coverage.scored_through; never written by a client.';

create or replace function public.job_postings_stamp_score_inputs()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.score_inputs_changed_at := pg_catalog.now();
  return new;
end;
$$;

revoke execute on function public.job_postings_stamp_score_inputs() from public, anon, authenticated;

drop trigger if exists job_postings_stamp_score_inputs_insert on public.job_postings;
create trigger job_postings_stamp_score_inputs_insert
  before insert on public.job_postings
  for each row
  execute function public.job_postings_stamp_score_inputs();

drop trigger if exists job_postings_stamp_score_inputs_update on public.job_postings;
create trigger job_postings_stamp_score_inputs_update
  before update on public.job_postings
  for each row
  when (
    old.title is distinct from new.title
    or old.structured_jd is distinct from new.structured_jd
    or old.seniority is distinct from new.seniority
    or old.posted_at is distinct from new.posted_at
    or old.unlisted_at is distinct from new.unlisted_at
    or old.admin_review_decision is distinct from new.admin_review_decision
    or (new.status = 'open' and old.status is distinct from new.status)
    or (new.superseded_at is null and old.superseded_at is not null)
  )
  execute function public.job_postings_stamp_score_inputs();

-- ── organizations: an organisation becoming verified makes its postings eligible ─────────────────────────────────────────

create or replace function public.organizations_stamp_posting_eligibility()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.job_postings
     set score_inputs_changed_at = pg_catalog.now()
   where organization_id = new.id
     and status = 'open';
  return null;
end;
$$;

revoke execute on function public.organizations_stamp_posting_eligibility() from public, anon, authenticated;

drop trigger if exists organizations_stamp_posting_eligibility on public.organizations;
create trigger organizations_stamp_posting_eligibility
  after update of verified on public.organizations
  for each row
  when (new.verified and old.verified is distinct from new.verified)
  execute function public.organizations_stamp_posting_eligibility();

-- ── resumes: the content stamp ────────────────────────────────────────────────────────────────────────────────────────────

alter table public.resumes
  add column if not exists content_changed_at timestamptz not null default now();

comment on column public.resumes.content_changed_at is
  'Trigger-set (0287). Last real change to structured_content (IS DISTINCT FROM), including changes that never touch updated_at. Compared for equality by match_score_coverage.resume_stamp.';

create or replace function public.resumes_stamp_content_changed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.content_changed_at := pg_catalog.now();
  elsif new.structured_content is distinct from old.structured_content then
    new.content_changed_at := pg_catalog.now();
  else
    new.content_changed_at := old.content_changed_at;
  end if;
  return new;
end;
$$;

revoke execute on function public.resumes_stamp_content_changed() from public, anon, authenticated;

drop trigger if exists resumes_stamp_content_changed on public.resumes;
create trigger resumes_stamp_content_changed
  before insert or update on public.resumes
  for each row
  execute function public.resumes_stamp_content_changed();
