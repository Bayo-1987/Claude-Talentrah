-- 0290 — SEARCH-SPEED-1: signed-in job search can use the text index again.
--
-- ── WHY ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- A signed-in search hit the statement timeout (57014). Under row level security the text-match operator (`@@`) is not
-- leakproof, so Postgres may not use it as an index condition: every open posting was read and its search_vector fetched,
-- whatever was searched for. The GIN index was never used.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- 1. job_search_private.matching_open_posting_ids: SECURITY DEFINER, so the index is usable. It returns IDS ONLY, of OPEN
--    postings matching the text, source and date window. It copies no row rule.
-- 2. search_job_postings stays SECURITY INVOKER and reads those ids from job_postings by primary key, so the SELECT policy
--    still decides which rows each caller sees. It ranks first, keeps the best 1,000 (the API never returned more), then
--    reads the wide columns, and breaks ties by id.
--
-- ── THE SCHEMA MUST NEVER BE EXPOSED BY THE API ──────────────────────────────────────────────────────────────────────────
-- The inner function sees past row level security by design: its ids include postings a caller may not read. It is safe
-- because `job_search_private` is not one of the API's schemas (supabase/config.toml, and the hosted dashboard's
-- "Exposed schemas"), so no client can call it. Adding it there would hand those ids to every signed-in user.
--
-- ADDITIVE: one schema, one function, one function body replaced (signature and returned columns unchanged, so its grants
-- stand). No table, column, index, policy or timeout changes. Rollback: supabase/rollbacks/0290_*.rollback.sql.

create schema job_search_private;
comment on schema job_search_private is
  'Helpers for job search that must not be callable by clients. NEVER add this schema to the API''s exposed schemas.';
revoke all on schema job_search_private from public, anon;
grant usage on schema job_search_private to authenticated, service_role;

create function job_search_private.matching_open_posting_ids(
  p_query text,
  p_since timestamptz,
  p_source_type public.job_source_type
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
rows 1000
as $$
  select j.id
  from public.job_postings j
  where j.status = 'open'
    and j.posted_at >= p_since
    and (p_source_type is null or j.source_type = p_source_type)
    and j.search_vector @@ websearch_to_tsquery('pg_catalog.english'::regconfig, p_query);
$$;

revoke all on function job_search_private.matching_open_posting_ids(text, timestamptz, public.job_source_type) from public, anon;
grant execute on function job_search_private.matching_open_posting_ids(text, timestamptz, public.job_source_type)
  to authenticated, service_role;

create or replace function public.search_job_postings(
  p_query text,
  p_since timestamptz,
  p_source_type public.job_source_type default null,
  p_work_types public.work_type[] default null,
  p_seniorities public.seniority_level[] default null,
  p_ids uuid[] default null
)
returns table (
  id uuid,
  source_type public.job_source_type,
  organization_id uuid,
  title text,
  company_name text,
  company_logo_url text,
  location text,
  work_type public.work_type,
  employment_type public.employment_type,
  seniority public.seniority_level,
  years_experience_min integer,
  description text,
  structured_jd jsonb,
  external_url text,
  external_source text,
  status public.job_status,
  posted_at timestamptz,
  last_checked_at timestamptz,
  dedup_fingerprint text,
  created_at timestamptz,
  expires_at timestamptz,
  removed_at timestamptz,
  removal_reason text,
  removed_by uuid,
  salary_min numeric,
  salary_max numeric,
  salary_currency text,
  salary_unit public.salary_unit,
  rank real
)
language sql
stable
security invoker
set search_path = public
as $$
  -- Rank the ids first and cut to 1,000 AFTER the row rules, so the cap counts only rows this caller can see.
  with ranked as (
    select
      j.id,
      j.posted_at,
      ts_rank(j.search_vector, websearch_to_tsquery('english', p_query)) as rank
    from job_search_private.matching_open_posting_ids(p_query, p_since, p_source_type) as m(id)
    join public.job_postings j on j.id = m.id
    where j.status = 'open'
      and j.posted_at >= p_since
      -- 0108's own rule, unchanged: unlisted is link-only except for the posting org itself,
      -- or (0127) a Path 3 approval.
      and (
        j.unlisted_at is null
        or public.is_org_member(j.organization_id)
        or j.admin_review_decision = 'approved'
      )
      and (p_source_type is null or j.source_type = p_source_type)
      -- Same "null means no filter, empty array matches nothing" contract
      -- postingsQuery() and promoted_jobs both use.
      and (p_work_types is null or j.work_type = any (p_work_types))
      and (p_seniorities is null or j.seniority = any (p_seniorities))
      and (p_ids is null or j.id = any (p_ids))
    order by rank desc, j.posted_at desc, j.id
    limit 1000
  )
  select
    j.id,
    j.source_type,
    j.organization_id,
    j.title,
    j.company_name,
    j.company_logo_url,
    j.location,
    j.work_type,
    j.employment_type,
    j.seniority,
    j.years_experience_min,
    j.description_preview,
    j.structured_jd,
    j.external_url,
    j.external_source,
    j.status,
    j.posted_at,
    j.last_checked_at,
    j.dedup_fingerprint,
    j.created_at,
    j.expires_at,
    j.removed_at,
    j.removal_reason,
    j.removed_by,
    j.salary_min,
    j.salary_max,
    j.salary_currency,
    j.salary_unit,
    r.rank
  from ranked r
  join public.job_postings j on j.id = r.id
  order by r.rank desc, r.posted_at desc, r.id;
$$;

-- Asserted rather than re-granted: a real regression fails the migration.
do $$
declare
  inner_fn constant text := 'job_search_private.matching_open_posting_ids(text, timestamptz, public.job_source_type)';
  outer_fn constant text := 'public.search_job_postings(text, timestamptz, public.job_source_type, public.work_type[], public.seniority_level[], uuid[])';
begin
  if has_schema_privilege('anon', 'job_search_private', 'usage') or has_function_privilege('anon', inner_fn, 'execute') then
    raise exception 'the inner search function is reachable by anon.';
  end if;
  if not has_function_privilege('authenticated', inner_fn, 'execute') or not has_schema_privilege('authenticated', 'job_search_private', 'usage') then
    raise exception 'authenticated cannot use the inner search function; search would fail for every signed-in user.';
  end if;
  if has_function_privilege('anon', outer_fn, 'execute') then
    raise exception 'search_job_postings is executable by anon; 0100 revoked it.';
  end if;
  if not has_function_privilege('authenticated', outer_fn, 'execute') then
    raise exception 'search_job_postings lost its authenticated EXECUTE grant.';
  end if;
  if (select prosecdef from pg_proc where oid = outer_fn::regprocedure) then
    raise exception 'search_job_postings must stay SECURITY INVOKER: row level security decides what a caller sees.';
  end if;
end $$;
