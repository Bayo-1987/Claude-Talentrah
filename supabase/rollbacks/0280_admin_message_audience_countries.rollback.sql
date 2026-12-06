-- Rollback of 0280: restores the old resolve_admin_segment (the `country` key only) and, ONLY when no message uses `countries`, the old segment_params constraint.
-- Idempotent: it runs cleanly where 0280 was never applied and can be run twice.
-- WHY THE CONSTRAINT MAY STAY WIDE: a message that already holds `countries` would violate the old constraint, and a message cannot be edited after it leaves draft. So the constraint is narrowed
-- only when nothing uses the key; otherwise it is left as it is (a notice says so). With the old function in place a draft that uses `countries` is refused at Prepare (22023), which is the safe
-- failure; a message already prepared is unaffected (its recipients are frozen).
set local lock_timeout = '3s';

create or replace function public.resolve_admin_segment(p_key text, p_params jsonb, p_actor uuid)
returns setof uuid
language plpgsql
security definer
set search_path = ''
as $segment$
declare
  v_days integer;
  v_since date;
  v_country text;
begin
  if p_actor is null then
    raise exception 'invalid parameter' using errcode = '22023';
  end if;
  if not public.admin_has_permission(p_actor, 'user_messaging') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_key is null or p_key not in ('everyone', 'seekers', 'employers', 'verified_employers', 'inactive_seekers', 'signed_up_since', 'country', 'self_test') then
    raise exception 'invalid parameter' using errcode = '22023';
  end if;
  if p_params is null or jsonb_typeof(p_params) <> 'object' or (p_params - array['days', 'since', 'country']) <> '{}'::jsonb then
    raise exception 'invalid parameter' using errcode = '22023';
  end if;
  if p_key = 'inactive_seekers' then
    -- compared as text: jsonb reads 30.0 as equal to 30, and the cast below would then fail with the wrong error
    if jsonb_typeof(p_params -> 'days') is distinct from 'number' or (p_params ->> 'days') not in ('30', '60', '90') then
      raise exception 'invalid parameter' using errcode = '22023';
    end if;
    v_days := (p_params ->> 'days')::integer;
  elsif p_key = 'signed_up_since' then
    if jsonb_typeof(p_params -> 'since') is distinct from 'string' or (p_params ->> 'since') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'invalid parameter' using errcode = '22023';
    end if;
    begin
      v_since := (p_params ->> 'since')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid parameter' using errcode = '22023';
    end;
  elsif p_key = 'country' then
    v_country := lower(btrim(p_params ->> 'country'));
  end if;

  return query
  select p.id
    from public.profiles p
   where p.deletion_requested_at is null
     and not public.is_qa_account(p.email, p.first_name, p.last_name, p.referral_leaderboard_display_name)
     and case p_key
           when 'everyone' then true
           when 'seekers' then not exists (select 1 from public.organization_members m where m.user_id = p.id)
           when 'employers' then exists (select 1 from public.organization_members m where m.user_id = p.id)
           when 'verified_employers' then exists (select 1 from public.organization_members m join public.organizations o on o.id = m.organization_id where m.user_id = p.id and o.verified)
           when 'inactive_seekers' then not exists (select 1 from public.organization_members m where m.user_id = p.id)
                                        and p.last_active_at is not null and p.last_active_at < pg_catalog.now() - pg_catalog.make_interval(days => v_days)
           when 'signed_up_since' then p.created_at >= (v_since::timestamp at time zone 'UTC')
           when 'country' then v_country is not null and v_country not in ('', 'other') and lower(btrim(p.country)) = v_country
           when 'self_test' then p.id = p_actor
           else false
         end
   order by p.id;
end
$segment$;

revoke all on function public.resolve_admin_segment(text, jsonb, uuid) from public, anon, authenticated, service_role;
grant execute on function public.resolve_admin_segment(text, jsonb, uuid) to service_role;

do $$
begin
  if exists (select 1 from public.admin_messages where segment_params ? 'countries') then
    raise notice '0280 rollback: the segment_params constraint is left wide because a message uses countries';
  else
    alter table public.admin_messages drop constraint if exists admin_messages_segment_params_check;
    alter table public.admin_messages add constraint admin_messages_segment_params_check check (jsonb_typeof(segment_params) = 'object' and (segment_params - array['days', 'since', 'country']) = '{}'::jsonb);
  end if;
end
$$;
