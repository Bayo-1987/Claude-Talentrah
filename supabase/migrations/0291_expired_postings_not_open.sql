-- 0291 — EXPIRED-AT-READ, part 2: the database treats a job past its closing date as closed (owner decision, 28 Dec 2026).
--
-- THE RULE, in one place: public.job_posting_is_open(status, expires_at) = status is open AND (no date OR the date is after now). Equal to now is closed; no date never passes.
-- The app's twin is src/lib/jobs/posting-open.ts; tests/jobs/expired-at-read-database.test.ts holds the two to the same answers.
--
-- The sweep still does the real close. Nothing here writes to a posting because it was read.
--
-- ELEVEN FUNCTIONS are replaced, each from the live definition of a database built from main, and ONLY their open test changes: the Auto-Apply claim, job search (both
-- 0290 functions), landing counts, promoted jobs, interview offers (two), duplicate handling (three) and claim candidates. Signatures, owners, grants, security
-- definer/invoker, volatility and search_path are unchanged (`create or replace` keeps the grants). BEFORE APPLYING to a hosted project, compare its current
-- definitions with the ones in the rollback file: a function changed there by hand would be overwritten.
--
-- NOT STRICT and NO SET CLAUSE on the helper, on purpose: either would stop Postgres inlining it, and a search or a count would then call it row by row and lose the
-- index. It is safe without SET because it is written as a SQL-standard body (RETURN ...), which is parsed once, here, not against a caller's search_path. The
-- security advisor still reports "function_search_path_mutable" (WARN) for it; that is accepted.
--
-- ADDITIVE: one new function, eleven bodies replaced. No table, column, index, policy or data. Rollback: supabase/rollbacks/0291_expired_postings_not_open.rollback.sql.

create function public.job_posting_is_open(p_status public.job_status, p_expires_at timestamptz)
returns boolean
language sql
stable
return p_status = 'open'::public.job_status and (p_expires_at is null or p_expires_at > pg_catalog.now());

comment on function public.job_posting_is_open(public.job_status, timestamptz) is
  'Is a job posting open right now: status open and no closing date or one still ahead. No SET clause on purpose (it must stay inlinable).';

revoke all on function public.job_posting_is_open(public.job_status, timestamptz) from public;
grant execute on function public.job_posting_is_open(public.job_status, timestamptz) to anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.auto_apply_claim_submission(p_user_id uuid, p_queue_id uuid, p_min_score integer, p_daily_cap integer, p_free_per_week integer, p_credit_cost integer, p_has_active_pass boolean DEFAULT false)
 RETURNS TABLE(ok boolean, reason text, charge integer, job_posting_id uuid, source_type job_source_type, pass_covered boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row public.auto_apply_queue%rowtype;
  v_live_score integer;
  v_explanation jsonb;
  v_matched_count integer;
  v_missing_count integer;
  v_job_open boolean;
  v_used_24h integer;
  v_used_7d integer;
  v_charge integer := 0;
  v_balance integer;
  v_pass_covered boolean := false;
begin
  insert into public.auto_apply_settings (user_id) values (p_user_id)
    on conflict (user_id) do nothing;
  perform 1 from public.auto_apply_settings s where s.user_id = p_user_id for update;

  select q.* into v_row from public.auto_apply_queue q
    where q.id = p_queue_id and q.user_id = p_user_id;
  if not found then
    return query select false, 'not_found'::text, 0, null::uuid, null::public.job_source_type, false;
    return;
  end if;
  if v_row.status <> 'pending' then
    return query select false, 'already_decided'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  -- 0202: a superseded duplicate is not an open job for this purpose — the same refusal a closed one gets.
  select (public.job_posting_is_open(j.status, j.expires_at) and j.superseded_at is null) into v_job_open
    from public.job_postings j where j.id = v_row.job_posting_id;
  if v_job_open is distinct from true then
    update public.auto_apply_queue q set status = 'expired', decided_at = now() where q.id = p_queue_id;
    return query select false, 'job_closed'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  -- Live, not snapshotted — same reasoning as always (0034's own header).
  select ms.score, ms.explanation into v_live_score, v_explanation from public.match_scores ms
    where ms.user_id = p_user_id and ms.job_posting_id = v_row.job_posting_id;
  if v_live_score is null or v_live_score < p_min_score then
    return query select false, 'below_threshold'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  -- A thin screenable-tag denominator is refused UNCONDITIONALLY here, even
  -- though queue.ts (src/lib/auto-apply/queue.ts) also excludes these at
  -- queuing time so a user shouldn't normally see one reach this gate at
  -- all. This re-check is the real backstop: it is what actually decides,
  -- the same way the live score re-check above is the real backstop for the
  -- threshold, not the queue row's stale snapshot.
  v_matched_count := coalesce(jsonb_array_length(v_explanation -> 'matchedSkills'), 0);
  v_missing_count := coalesce(jsonb_array_length(v_explanation -> 'missingSkills'), 0);
  if (v_matched_count + v_missing_count) <= 2 then
    return query select false, 'thin_match'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  -- External postings are handed off, never submitted: no cap, no charge.
  -- Claimed here so the log records the hand-off, but it costs nothing.
  if v_row.source_type = 'external' then
    update public.auto_apply_queue q
      set status = 'handed_off', decided_at = now()
      where q.id = p_queue_id;
    return query select true, 'handed_off'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  select count(*) into v_used_24h from public.auto_apply_queue q
    where q.user_id = p_user_id and q.status = 'submitted'
      and q.decided_at > now() - interval '24 hours';
  if v_used_24h >= p_daily_cap then
    return query select false, 'daily_cap'::text, 0, v_row.job_posting_id, v_row.source_type, false;
    return;
  end if;

  select count(*) into v_used_7d from public.auto_apply_queue q
    where q.user_id = p_user_id and q.status = 'submitted'
      and q.decided_at > now() - interval '7 days';
  if v_used_7d >= p_free_per_week then
    if p_has_active_pass then
      v_pass_covered := true;
    else
      v_charge := p_credit_cost;
      select p.credits_balance into v_balance from public.profiles p where p.id = p_user_id;
      if coalesce(v_balance, 0) < v_charge then
        return query select false, 'insufficient_credits'::text, v_charge,
                            v_row.job_posting_id, v_row.source_type, false;
        return;
      end if;
    end if;
  end if;

  update public.auto_apply_queue q
    set status = 'submitted', decided_at = now(), credits_spent = v_charge
    where q.id = p_queue_id;

  return query select true, 'submitted'::text, v_charge, v_row.job_posting_id, v_row.source_type, v_pass_covered;
end;
$function$
;

CREATE OR REPLACE FUNCTION job_search_private.matching_open_posting_ids(p_query text, p_since timestamp with time zone, p_source_type job_source_type)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select j.id
  from public.job_postings j
  where public.job_posting_is_open(j.status, j.expires_at)
    and j.posted_at >= p_since
    and (p_source_type is null or j.source_type = p_source_type)
    and j.search_vector @@ websearch_to_tsquery('pg_catalog.english'::regconfig, p_query);
$function$
;

CREATE OR REPLACE FUNCTION public.search_job_postings(p_query text, p_since timestamp with time zone, p_source_type job_source_type DEFAULT NULL::job_source_type, p_work_types work_type[] DEFAULT NULL::work_type[], p_seniorities seniority_level[] DEFAULT NULL::seniority_level[], p_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(id uuid, source_type job_source_type, organization_id uuid, title text, company_name text, company_logo_url text, location text, work_type work_type, employment_type employment_type, seniority seniority_level, years_experience_min integer, description text, structured_jd jsonb, external_url text, external_source text, status job_status, posted_at timestamp with time zone, last_checked_at timestamp with time zone, dedup_fingerprint text, created_at timestamp with time zone, expires_at timestamp with time zone, removed_at timestamp with time zone, removal_reason text, removed_by uuid, salary_min numeric, salary_max numeric, salary_currency text, salary_unit salary_unit, rank real)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- Rank the ids first and cut to 1,000 AFTER the row rules, so the cap counts only rows this caller can see.
  with ranked as (
    select
      j.id,
      j.posted_at,
      ts_rank(j.search_vector, websearch_to_tsquery('english', p_query)) as rank
    from job_search_private.matching_open_posting_ids(p_query, p_since, p_source_type) as m(id)
    join public.job_postings j on j.id = m.id
    where public.job_posting_is_open(j.status, j.expires_at)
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
$function$
;

CREATE OR REPLACE FUNCTION public.job_landing_facet_counts(p_floor timestamp with time zone)
 RETURNS TABLE(remote_count bigint, nigeria_count bigint, ghana_count bigint, kenya_count bigint, south_africa_count bigint, lagos_count bigint, abuja_count bigint, nairobi_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select
    count(*) filter (where work_type = 'remote') as remote_count,
    -- Nigeria: literal name match OR one of its single-country-source blind
    -- fallbacks (src/lib/jobs/country.ts SOURCE_COUNTRY_FALLBACK).
    count(*) filter (
      where work_type = 'remote'
        and (
          location ilike '%Nigeria%'
          or external_source in (
            'schema-org:workable-nigeria',
            'schema-org:workable-lagos',
            'schema-org:workable-abuja',
            'schema-org:workable-ibadan',
            'schema-org:workable-port-harcourt'
          )
        )
    ) as nigeria_count,
    count(*) filter (
      where work_type = 'remote'
        and (location ilike '%Ghana%' or external_source = 'schema-org:workable-ghana')
    ) as ghana_count,
    count(*) filter (
      where work_type = 'remote'
        and (location ilike '%Kenya%' or external_source = 'schema-org:workable-kenya')
    ) as kenya_count,
    count(*) filter (
      where work_type = 'remote'
        and (location ilike '%South Africa%' or external_source = 'schema-org:workable-south-africa')
    ) as south_africa_count,
    -- Cities (src/lib/seo/landing-pages.ts CITY_LANDING_PAGES) — no
    -- work_type filter, matching loadCityJobs/the original city loop.
    count(*) filter (where location ilike '%lagos%') as lagos_count,
    count(*) filter (
      where location ilike '%abuja%'
         or location ilike '%fct%'
         or location ilike '%federal capital territory%'
    ) as abuja_count,
    count(*) filter (where location ilike '%nairobi%') as nairobi_count
  from public.job_postings
  where unlisted_at is null
    and public.job_posting_is_open(status, expires_at)
    and posted_at >= p_floor;
$function$
;

CREATE OR REPLACE FUNCTION public.promoted_jobs(p_min_score integer DEFAULT 60, p_work_types work_type[] DEFAULT NULL::work_type[], p_seniorities seniority_level[] DEFAULT NULL::seniority_level[], p_limit integer DEFAULT 2)
 RETURNS TABLE(job_posting_id uuid, campaign_id uuid, match_score integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select j.id, c.id, ms.score
    from public.ad_campaigns c
    join public.job_postings j
      on j.id = c.job_posting_id
     and public.job_posting_is_open(j.status, j.expires_at)
     -- NEW (0202). A paid slot never shows a superseded duplicate either.
     and j.superseded_at is null
    join public.match_scores ms
      on ms.job_posting_id = j.id
     and ms.user_id = (select auth.uid())
   where (select auth.uid()) is not null
     and c.status = 'active'
     and (c.ends_on is null or current_date <= c.ends_on)
     -- NEW (0109). A paid slot clears the same verification gate as an
     -- organic one. Anchored on the POSTING's organisation, because it is the
     -- posting that gets listed.
     and exists (
       select 1 from public.organizations o
        where o.id = j.organization_id
          and o.verified
     )
     -- D1: the seeker's own filters and threshold bind a paid slot exactly as
     -- they bind an organic one. A null array means "no filter applied" —
     -- the feed passes null, not an empty array, when a dimension is unset.
     and ms.score >= p_min_score
     and (p_work_types is null or j.work_type = any (p_work_types))
     and (p_seniorities is null or j.seniority = any (p_seniorities))
     -- The employer's targeting, unchanged.
     and (c.target_locations is null or j.location = any (c.target_locations))
     and (c.target_seniority is null or j.seniority = any (c.target_seniority))
     and (c.target_employment_type is null or j.employment_type = any (c.target_employment_type))
   order by ms.score desc, c.created_at asc
   limit greatest(p_limit, 0);
$function$
;

CREATE OR REPLACE FUNCTION public.create_interview_offer(p_user uuid, p_application uuid, p_kind text, p_note text, p_slots jsonb)
 RETURNS TABLE(ok boolean, outcome text, offer_id uuid, message_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job uuid;
  v_org uuid;
  v_jopen boolean;
  v_jsource public.job_source_type;
  v_title text;
  v_applied timestamptz;
  v_deleting timestamptz;
  v_astatus public.applicant_review_status;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_n integer;
  v_cnt integer;
  v_distinct integer;
  v_zoned integer;
  v_min timestamptz;
  v_max timestamptz;
  v_dmin integer;
  v_dmax integer;
  v_claim uuid;
  v_offer uuid;
begin
  select a.job_posting_id, a.applied_at, pr.deletion_requested_at, j.organization_id, public.job_posting_is_open(j.status, j.expires_at), j.source_type, j.title
    into v_job, v_applied, v_deleting, v_org, v_jopen, v_jsource, v_title
    from public.applications a
    join public.job_postings j on j.id = a.job_posting_id
    join public.profiles pr on pr.id = a.user_id
   where a.id = p_application;
  if not found or v_org is null or v_jsource is distinct from 'internal'::public.job_source_type then
    return query select false, 'not_found'::text, null::uuid, null::uuid; return;
  end if;
  if not exists (select 1 from public.organization_members m where m.organization_id = v_org and m.user_id = p_user) then
    return query select false, 'not_found'::text, null::uuid, null::uuid; return;
  end if;
  if v_jopen is distinct from true then
    return query select false, 'job_not_open'::text, null::uuid, null::uuid; return;
  end if;
  select eas.status into v_astatus from public.employer_applicant_status eas where eas.application_id = p_application;
  -- Eligibility is what the employer can SEE (employer_job_applicants: applied, applicant not deleting) plus the employer's OWN status. The candidate's private tracker stage (applications.stage) is never read here: the employer must not be able to learn it.
  if v_applied is null or v_deleting is not null or v_astatus in ('not_a_fit'::public.applicant_review_status, 'hired'::public.applicant_review_status) then
    return query select false, 'application_closed'::text, null::uuid, null::uuid; return;
  end if;
  if p_kind is null or p_kind not in ('video', 'phone', 'in_person') then
    return query select false, 'bad_kind'::text, null::uuid, null::uuid; return;
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 500 then
    return query select false, 'bad_note'::text, null::uuid, null::uuid; return;
  end if;
  v_n := case when p_slots is not null and pg_catalog.jsonb_typeof(p_slots) = 'array' then pg_catalog.jsonb_array_length(p_slots) else 0 end;
  if v_n < 2 or v_n > 5 then
    return query select false, 'bad_slots'::text, null::uuid, null::uuid; return;
  end if;
  begin
    select pg_catalog.count(*), pg_catalog.count(distinct s.t), pg_catalog.count(*) filter (where s.zoned), pg_catalog.min(s.t), pg_catalog.max(s.t), pg_catalog.min(s.d), pg_catalog.max(s.d)
      into v_cnt, v_distinct, v_zoned, v_min, v_max, v_dmin, v_dmax
      from (select (e ->> 'starts_at')::timestamptz as t,
                   (e ->> 'duration_minutes')::integer as d,
                   coalesce((e ->> 'starts_at') ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$', false) as zoned
              from pg_catalog.jsonb_array_elements(p_slots) e) s;
  exception when others then
    return query select false, 'bad_slots'::text, null::uuid, null::uuid; return;
  end;
  -- every time carries an explicit UTC offset, all distinct, between one hour and 60 days from now; every length is 15 to 240
  if v_cnt is distinct from v_n or v_distinct is distinct from v_n or v_zoned is distinct from v_n
     or v_min is null or v_min < pg_catalog.now() + interval '1 hour' or v_max > pg_catalog.now() + interval '60 days'
     or v_dmin is null or v_dmin < 15 or v_dmax > 240 then
    return query select false, 'bad_slots'::text, null::uuid, null::uuid; return;
  end if;
  -- an open offer whose times have all passed has expired: close it now so it can never block a new invitation (its claimed 20/day unit stays counted; nothing here touches applicant_messages)
  update public.interview_offers o set status = 'expired'
   where o.application_id = p_application and o.status = 'open'
     and not exists (select 1 from public.interview_slots sl where sl.offer_id = o.id and sl.starts_at > pg_catalog.now());
  if exists (select 1 from public.interview_offers o where o.application_id = p_application and o.status = 'open') then
    return query select false, 'already_open'::text, null::uuid, null::uuid; return;
  end if;
  -- The ONE 20/day counter (0256), claimed LAST. It is resolved when this function RUNS, not when it is created. NULL = the organisation has used its 20 for the UTC day and nothing was written.
  v_claim := public.claim_applicant_message(v_org, p_application, v_job, p_user, 'interview_invite',
                                            pg_catalog.left('Interview invitation: ' || coalesce(nullif(pg_catalog.btrim(v_title), ''), 'a role'), 200),
                                            'Interview invitation (times offered).', 20);
  if v_claim is null then
    return query select false, 'rate_limited'::text, null::uuid, null::uuid; return;
  end if;
  insert into public.interview_offers (application_id, job_posting_id, organization_id, created_by, kind, note, message_id)
  values (p_application, v_job, v_org, p_user, p_kind, v_note, v_claim)
  on conflict (application_id) where status = 'open' do nothing
  returning id into v_offer;
  if v_offer is null then
    -- lost the race to another open offer for this application: hand the unit back (conditional, so it happens once)
    update public.applicant_messages set status = 'failed', failure_reason = 'interview offer not created: another open offer exists' where id = v_claim and status = 'claimed';
    return query select false, 'already_open'::text, null::uuid, null::uuid; return;
  end if;
  insert into public.interview_slots (offer_id, starts_at, duration_minutes)
  select v_offer, (e ->> 'starts_at')::timestamptz, (e ->> 'duration_minutes')::integer from pg_catalog.jsonb_array_elements(p_slots) e;
  return query select true, 'created'::text, v_offer, v_claim;
end
$function$
;

CREATE OR REPLACE FUNCTION public.interview_offer_state(p_offer uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v record;
begin
  select o.status as ostatus, public.job_posting_is_open(j.status, j.expires_at) as jopen, eas.status as astatus, pr.deletion_requested_at as deleting,
         exists (select 1 from public.interview_slots s where s.offer_id = o.id and s.starts_at > pg_catalog.now()) as has_future
    into v
    from public.interview_offers o
    join public.applications a on a.id = o.application_id
    join public.profiles pr on pr.id = a.user_id
    join public.job_postings j on j.id = o.job_posting_id
    left join public.employer_applicant_status eas on eas.application_id = o.application_id
   where o.id = p_offer;
  if not found then return 'not_found'; end if;
  if v.ostatus = 'booked' then return 'booked'; end if;
  if v.ostatus = 'cancelled' then return 'cancelled'; end if;
  if v.ostatus = 'expired' then return 'expired'; end if;
  if v.jopen is distinct from true then return 'closed_job'; end if;
  if v.astatus in ('not_a_fit'::public.applicant_review_status, 'hired'::public.applicant_review_status) then return 'closed_rejected'; end if;
  if v.deleting is not null then return 'closed_deleted'; end if;
  if not v.has_future then return 'expired'; end if;
  return 'open';
end
$function$
;

CREATE OR REPLACE FUNCTION public.job_supersession_plan(p_companies text[] DEFAULT NULL::text[])
 RETURNS TABLE(job_id uuid, keeper_id uuid, company_name text, title text, location text, posted_at timestamp with time zone, external_url text, keeper_posted_at timestamp with time zone, keeper_external_url text, group_size integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with open_ext as (
    select j.id, j.company_name, j.title, j.location, j.external_url, j.posted_at, j.created_at,
           lower(btrim(j.company_name)) as c,
           lower(btrim(j.title)) as t,
           lower(btrim(coalesce(j.location, ''))) as l,
           md5(regexp_replace(lower(btrim(j.description)), '\s+', ' ', 'g')) as d
      from public.job_postings j
     where j.source_type = 'external'
       and public.job_posting_is_open(j.status, j.expires_at)
       and j.posted_at is not null
       and length(btrim(coalesce(j.description, ''))) >= 80
       -- Optional scope. Groups are per company, so restricting by company never splits a group.
       and (p_companies is null
            or lower(btrim(j.company_name)) in (select lower(btrim(x)) from unnest(p_companies) as x))
  ), ranked as (
    select o.*,
           count(*) over (partition by o.c, o.t, o.l, o.d) as n,
           first_value(o.id) over (partition by o.c, o.t, o.l, o.d order by o.posted_at desc, o.created_at asc, o.id asc) as keeper,
           row_number() over (partition by o.c, o.t, o.l, o.d order by o.posted_at desc, o.created_at asc, o.id asc) as rn
      from open_ext o
  )
  select r.id, r.keeper, r.company_name, r.title, r.location, r.posted_at, r.external_url,
         k.posted_at, k.external_url, r.n::integer
    from ranked r
    join ranked k on k.id = r.keeper
   where r.rn > 1;
$function$
;

CREATE OR REPLACE FUNCTION public.apply_job_supersession(p_companies text[] DEFAULT NULL::text[])
 RETURNS TABLE(superseded integer, restored integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_superseded integer;
  v_restored integer;
begin
  -- Mark, or re-point, every loser the plan lists.
  with plan as (select p.job_id, p.keeper_id from public.job_supersession_plan(p_companies) p),
       upd as (
         update public.job_postings j
            set superseded_by = plan.keeper_id,
                superseded_at = coalesce(j.superseded_at, now())
           from plan
          where j.id = plan.job_id
            and j.superseded_by is distinct from plan.keeper_id
         returning 1
       )
  select count(*)::integer into v_superseded from upd;

  -- Un-hide an OPEN row the plan no longer lists: its keeper left the open set (closed, removed) or the text diverged.
  -- It stays status open throughout; this only clears the flag, so the job reappears while the source still lists it.
  with plan as (select p.job_id from public.job_supersession_plan(p_companies) p),
       upd as (
         update public.job_postings j
            set superseded_by = null, superseded_at = null
          where j.superseded_at is not null
            and public.job_posting_is_open(j.status, j.expires_at)
            and (p_companies is null
                 or lower(btrim(j.company_name)) in (select lower(btrim(x)) from unnest(p_companies) as x))
            and not exists (select 1 from plan where plan.job_id = j.id)
         returning 1
       )
  select count(*)::integer into v_restored from upd;

  -- A review-queue entry for a job that is now hidden would render as "Untitled role at Unknown company" (the queue row
  -- carries no snapshot) and could never be confirmed (auto_apply_claim_submission refuses it as job_closed). Expire it,
  -- the same terminal state that refusal uses; the keeper reaches the user through the normal scan if it matches.
  update public.auto_apply_queue q
     set status = 'expired', decided_at = now()
   where q.status = 'pending'
     and exists (select 1 from public.job_postings j where j.id = q.job_posting_id and j.superseded_at is not null);

  return query select v_superseded, v_restored;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.superseded_job_target(p_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select k.id
    from public.job_postings j
    join public.job_postings k on k.id = j.superseded_by
   where j.id = p_id
     and j.superseded_at is not null
     and k.source_type = 'external'
     and public.job_posting_is_open(k.status, k.expires_at)
     and k.superseded_at is null;
$function$
;

CREATE OR REPLACE FUNCTION public.job_posting_claim_candidates(p_organization_id uuid)
 RETURNS TABLE(id uuid, title text, location text, company_name text, external_url text, external_source text, posted_at timestamp with time zone, confidence text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select
    j.id,
    j.title,
    j.location,
    j.company_name,
    j.external_url,
    j.external_source,
    j.posted_at,
    case
      when o.domain is not null and public.job_posting_external_host(j.external_url) = o.domain
        then 'domain'
      else 'name'
    end as confidence
  from public.job_postings j
  join public.organizations o on o.id = p_organization_id
  where j.source_type = 'external'
    and public.job_posting_is_open(j.status, j.expires_at)
    and j.claimed_by_organization_id is null
    and (
      (o.domain is not null and public.job_posting_external_host(j.external_url) = o.domain)
      or public.normalize_company_name(j.company_name) = public.normalize_company_name(o.name)
    )
  order by
    (o.domain is not null and public.job_posting_external_host(j.external_url) = o.domain) desc,
    j.posted_at desc
  limit 25;
$function$
;
