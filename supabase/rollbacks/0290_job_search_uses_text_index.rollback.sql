-- Undo of 0290_job_search_uses_text_index.sql: puts back 0127's search_job_postings exactly, then removes the inner
-- function and its schema. No data is touched. `create or replace` keeps the existing grants.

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
    ts_rank(j.search_vector, websearch_to_tsquery('english', p_query)) as rank
  from public.job_postings j
  where j.status = 'open'
    and j.posted_at >= p_since
    -- 0108's own rule, unchanged: unlisted is link-only except for the
    -- posting org itself.
    -- NEW (0127): OR a Path 3 approval — mirrors the feed's own fix and
    -- RLS's own independence from unlisted_at (0119).
    and (
      j.unlisted_at is null
      or public.is_org_member(j.organization_id)
      or j.admin_review_decision = 'approved'
    )
    and j.search_vector @@ websearch_to_tsquery('english', p_query)
    and (p_source_type is null or j.source_type = p_source_type)
    -- Same "null means no filter, empty array matches nothing" contract
    -- postingsQuery() and promoted_jobs both use.
    and (p_work_types is null or j.work_type = any (p_work_types))
    and (p_seniorities is null or j.seniority = any (p_seniorities))
    and (p_ids is null or j.id = any (p_ids))
  order by rank desc, j.posted_at desc;
$$;

drop function if exists job_search_private.matching_open_posting_ids(text, timestamptz, public.job_source_type);
drop schema if exists job_search_private;
