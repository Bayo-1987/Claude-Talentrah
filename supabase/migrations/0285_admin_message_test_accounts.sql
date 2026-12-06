-- 0285 (TEST-ACCOUNTS-AUDIENCE-1): an admin message can be aimed at the owner's own list of test accounts, for owner-run email tests.
--
-- ── WHAT THIS CHANGES ───────────────────────────────────────────────────────────────────────────────────────────────────────────
--   NEW TABLE   public.admin_test_accounts (user_id uuid primary key references profiles on delete cascade, added_at). The list is written ONLY by owner-run SQL: row level security is on with
--               no policy, and the ONLY privilege granted on it is SELECT for service_role (nothing to public, anon or authenticated; no insert, update, delete, truncate, references or trigger for anyone), so the service key can read the list but nothing the app holds can change it. The resolver below reads it,
--               as its owner (security definer).
--   NEW TRIGGER admin_test_accounts_cap (before insert, for each row): at most FIVE rows. It takes its own advisory lock (not the mass-email one), so two sessions inserting at once are
--               serialised and the second counts the first's committed row. One statement inserting six rows is refused too (each row sees the rows before it).
--   WIDENED     admin_messages_segment_key_check: the key `test_accounts`.
--   RECREATED   admin_messages_segment_params_check: 0280's text exactly, plus ONE clause: a test_accounts message carries no parameter at all.
--   REPLACED    resolve_admin_segment(text, jsonb, uuid): 0280's body with exactly three edits (the key in the list, the parameter rule for the key, the CASE arm). Same arguments, security
--               definer, empty search_path, same grants (service role only). The country rules are untouched.
--
-- ── WHAT THIS DOES NOT CHANGE ───────────────────────────────────────────────────────────────────────────────────────────────────
--   THE QA EXCLUSION STAYS. The resolver still leaves out every QA account and every pending deletion, for every key including this one: a QA-flagged account on the list is simply not reached.
--   There is no exemption anywhere. The send-time eligibility function (which asks the same question again for each batch) is not replaced or even named here.
--
-- ── HOW TO USE IT (owner-run SQL, once per account; the cap is 5) ───────────────────────────────────────────────────────────────
--   insert into public.admin_test_accounts (user_id) values ('<profile id>');      -- a 6th is refused (23514)
--   delete from public.admin_test_accounts where user_id = '<profile id>';
--
-- ── ROLLBACK ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
--   supabase/rollbacks/0285_admin_message_test_accounts.rollback.sql restores 0280's resolver and both constraints, refuses while any message uses the key, and drops the trigger, its function and the table.

set local lock_timeout = '3s';

-- Refuse to run unless 0280 is applied: this migration replaces 0280's resolver whole, and recreating the params constraint without `countries` would silently remove the countries audience.
do $$
begin
  if not exists (select 1 from pg_constraint c where c.conname = 'admin_messages_segment_params_check' and c.conrelid = 'public.admin_messages'::regclass
                 and pg_get_constraintdef(c.oid) like '%countries%') then
    raise exception '0285: 0280 must be applied first (the segment_params constraint does not allow countries)';
  end if;
  if (select p.prosrc from pg_proc p where p.oid = 'public.resolve_admin_segment(text, jsonb, uuid)'::regprocedure) not like '%no country set%' then
    raise exception '0285: 0280 must be applied first (resolve_admin_segment does not carry the country rules)';
  end if;
end
$$;

create table public.admin_test_accounts (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  added_at timestamptz not null default pg_catalog.now()
);
alter table public.admin_test_accounts enable row level security;
revoke all on table public.admin_test_accounts from public, anon, authenticated, service_role;
grant select on table public.admin_test_accounts to service_role;

create or replace function public.admin_test_accounts_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $cap$
begin
  -- Its own lock key. Held to the end of the transaction, so a second session waits here until the first commits and then counts the first's row.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('admin_test_accounts_cap', 0));
  if (select pg_catalog.count(*) from public.admin_test_accounts) >= 5 then
    raise exception 'the test accounts list holds at most 5' using errcode = '23514';
  end if;
  return new;
end
$cap$;
revoke all on function public.admin_test_accounts_cap() from public, anon, authenticated, service_role;

create trigger admin_test_accounts_cap before insert on public.admin_test_accounts
  for each row execute function public.admin_test_accounts_cap();

alter table public.admin_messages drop constraint admin_messages_segment_key_check;
alter table public.admin_messages add constraint admin_messages_segment_key_check check (segment_key in ('everyone', 'seekers', 'employers', 'verified_employers', 'inactive_seekers', 'signed_up_since', 'country', 'self_test', 'test_accounts'));

alter table public.admin_messages drop constraint admin_messages_segment_params_check;
alter table public.admin_messages add constraint admin_messages_segment_params_check check (
  jsonb_typeof(segment_params) = 'object'
  and (segment_params - array['days', 'since', 'country', 'countries']) = '{}'::jsonb
  and (not (segment_params ? 'countries') or jsonb_typeof(segment_params -> 'countries') = 'array')
  and (segment_key <> 'test_accounts' or segment_params = '{}'::jsonb)
);

-- The audience of a segment: the ids only, from the closed list of segments. Every segment leaves out a pending deletion, a QA account and anyone without a profile (it starts from profiles).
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
  v_mode text := 'legacy';
  v_countries text[] := '{}';
  v_want_blank boolean := false;
  v_want_other boolean := false;
  v_elem jsonb;
  v_text text;
  v_n integer;
  v_listed_lower text[];
  v_listed constant text[] := array[
    'Afghanistan', 'Åland Islands', 'Albania', 'Algeria', 'American Samoa', 'Andorra',
    'Angola', 'Anguilla', 'Antarctica', 'Antigua and Barbuda', 'Argentina', 'Armenia',
    'Aruba', 'Australia', 'Austria', 'Azerbaijan', 'Bahamas', 'Bahrain',
    'Bangladesh', 'Barbados', 'Belarus', 'Belgium', 'Belize', 'Benin',
    'Bermuda', 'Bhutan', 'Bolivia', 'Bosnia and Herzegovina', 'Botswana', 'Bouvet Island',
    'Brazil', 'British Indian Ocean Territory', 'British Virgin Islands', 'Brunei', 'Bulgaria', 'Burkina Faso',
    'Burundi', 'Cambodia', 'Cameroon', 'Canada', 'Cape Verde', 'Caribbean Netherlands',
    'Cayman Islands', 'Central African Republic', 'Chad', 'Chile', 'China', 'Christmas Island',
    'Cocos (Keeling) Islands', 'Colombia', 'Comoros', 'Cook Islands', 'Costa Rica', 'Côte d''Ivoire',
    'Croatia', 'Cuba', 'Curaçao', 'Cyprus', 'Czechia', 'Democratic Republic of the Congo',
    'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic', 'Ecuador', 'Egypt',
    'El Salvador', 'Equatorial Guinea', 'Eritrea', 'Estonia', 'Eswatini', 'Ethiopia',
    'Falkland Islands', 'Faroe Islands', 'Fiji', 'Finland', 'France', 'French Guiana',
    'French Polynesia', 'French Southern Territories', 'Gabon', 'Gambia', 'Georgia', 'Germany',
    'Ghana', 'Gibraltar', 'Greece', 'Greenland', 'Grenada', 'Guadeloupe',
    'Guam', 'Guatemala', 'Guernsey', 'Guinea', 'Guinea-Bissau', 'Guyana',
    'Haiti', 'Heard and McDonald Islands', 'Honduras', 'Hong Kong', 'Hungary', 'Iceland',
    'India', 'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Isle of Man',
    'Israel', 'Italy', 'Jamaica', 'Japan', 'Jersey', 'Jordan',
    'Kazakhstan', 'Kenya', 'Kiribati', 'Kosovo', 'Kuwait', 'Kyrgyzstan',
    'Laos', 'Latvia', 'Lebanon', 'Lesotho', 'Liberia', 'Libya',
    'Liechtenstein', 'Lithuania', 'Luxembourg', 'Macao', 'Madagascar', 'Malawi',
    'Malaysia', 'Maldives', 'Mali', 'Malta', 'Marshall Islands', 'Martinique',
    'Mauritania', 'Mauritius', 'Mayotte', 'Mexico', 'Micronesia', 'Moldova',
    'Monaco', 'Mongolia', 'Montenegro', 'Montserrat', 'Morocco', 'Mozambique',
    'Myanmar', 'Namibia', 'Nauru', 'Nepal', 'Netherlands', 'New Caledonia',
    'New Zealand', 'Nicaragua', 'Niger', 'Nigeria', 'Niue', 'Norfolk Island',
    'North Korea', 'North Macedonia', 'Northern Mariana Islands', 'Norway', 'Oman', 'Pakistan',
    'Palau', 'Palestinian Territories', 'Panama', 'Papua New Guinea', 'Paraguay', 'Peru',
    'Philippines', 'Pitcairn Islands', 'Poland', 'Portugal', 'Puerto Rico', 'Qatar',
    'Republic of the Congo', 'Réunion', 'Romania', 'Russia', 'Rwanda', 'Samoa',
    'San Marino', 'São Tomé and Príncipe', 'Saudi Arabia', 'Senegal', 'Serbia', 'Seychelles',
    'Sierra Leone', 'Singapore', 'Sint Maarten', 'Slovakia', 'Slovenia', 'Solomon Islands',
    'Somalia', 'South Africa', 'South Georgia and South Sandwich Islands', 'South Korea', 'South Sudan', 'Spain',
    'Sri Lanka', 'St. Barthélemy', 'St. Helena', 'St. Kitts and Nevis', 'St. Lucia', 'St. Martin',
    'St. Pierre and Miquelon', 'St. Vincent and Grenadines', 'Sudan', 'Suriname', 'Svalbard and Jan Mayen', 'Sweden',
    'Switzerland', 'Syria', 'Taiwan', 'Tajikistan', 'Tanzania', 'Thailand',
    'Timor-Leste', 'Togo', 'Tokelau', 'Tonga', 'Trinidad and Tobago', 'Tunisia',
    'Türkiye', 'Turkmenistan', 'Turks and Caicos Islands', 'Tuvalu', 'U.S. Outlying Islands', 'U.S. Virgin Islands',
    'Uganda', 'Ukraine', 'United Arab Emirates', 'United Kingdom', 'United States', 'Uruguay',
    'Uzbekistan', 'Vanuatu', 'Vatican City', 'Venezuela', 'Vietnam', 'Wallis and Futuna',
    'Western Sahara', 'Yemen', 'Zambia', 'Zimbabwe'
  ];
begin
  if p_actor is null then
    raise exception 'invalid parameter' using errcode = '22023';
  end if;
  if not public.admin_has_permission(p_actor, 'user_messaging') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_key is null or p_key not in ('everyone', 'seekers', 'employers', 'verified_employers', 'inactive_seekers', 'signed_up_since', 'country', 'self_test', 'test_accounts') then
    raise exception 'invalid parameter' using errcode = '22023';
  end if;
  if p_params is null or jsonb_typeof(p_params) <> 'object' or (p_params - array['days', 'since', 'country', 'countries']) <> '{}'::jsonb then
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
    if p_params ? 'countries' then
      v_mode := 'list';
      if p_params ? 'country' or jsonb_typeof(p_params -> 'countries') <> 'array' then
        raise exception 'invalid parameter' using errcode = '22023';
      end if;
      v_n := jsonb_array_length(p_params -> 'countries');
      if v_n < 1 or v_n > 252 then
        raise exception 'invalid parameter' using errcode = '22023';
      end if;
      v_listed_lower := array(select pg_catalog.lower(x) from pg_catalog.unnest(v_listed) as x);
      for v_elem in select e from pg_catalog.jsonb_array_elements(p_params -> 'countries') as e loop
        if jsonb_typeof(v_elem) <> 'string' then
          raise exception 'invalid parameter' using errcode = '22023';
        end if;
        v_text := pg_catalog.lower(pg_catalog.btrim(v_elem #>> '{}'));
        if v_text = '' then
          raise exception 'invalid parameter' using errcode = '22023';
        elsif v_text = 'no country set' then
          v_want_blank := true;
        elsif v_text = 'other' then
          v_want_other := true;
        elsif v_text = any (v_listed_lower) then
          v_countries := pg_catalog.array_append(v_countries, v_text);
        else
          raise exception 'invalid parameter' using errcode = '22023';
        end if;
      end loop;
    else
      v_country := lower(btrim(p_params ->> 'country'));
    end if;
  elsif p_key = 'test_accounts' then
    -- the audience is the owner's list and nothing else: no parameter of any kind may steer it
    if p_params <> '{}'::jsonb then
      raise exception 'invalid parameter' using errcode = '22023';
    end if;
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
           when 'country' then case v_mode
                                 -- the old key, exactly as it was
                                 when 'legacy' then v_country is not null and v_country not in ('', 'other') and lower(btrim(p.country)) = v_country
                                 else (v_want_blank and (p.country is null or p.country ~ ('^[[:space:]' || pg_catalog.chr(160) || ']*$')))
                                   or (v_want_other and not (p.country is null or p.country ~ ('^[[:space:]' || pg_catalog.chr(160) || ']*$'))
                                       and lower(btrim(p.country)) <> all (v_listed_lower))
                                   or lower(btrim(p.country)) = any (v_countries)
                               end
           when 'self_test' then p.id = p_actor
           when 'test_accounts' then exists (select 1 from public.admin_test_accounts t where t.user_id = p.id)
           else false
         end
   order by p.id;
end
$segment$;

revoke all on function public.resolve_admin_segment(text, jsonb, uuid) from public, anon, authenticated, service_role;
grant execute on function public.resolve_admin_segment(text, jsonb, uuid) to service_role;

-- Self-check: stops the migration (and so rolls it back) if anything it is meant to leave behind is missing or open. It states facts from the catalogs (aclexplode), never from a grant it just made.
do $$
declare
  v_grantee text;
begin
  -- The table: service_role holds exactly {SELECT}; anon, authenticated and PUBLIC (grantee 0) hold nothing; so nobody holds INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER.
  -- The trigger function: no one holds anything. Every check reads aclexplode, so a privilege reached any other way (a default, a role membership) would show too.
  foreach v_grantee in array array['public', 'anon', 'authenticated', 'service_role'] loop
    if (select coalesce(pg_catalog.string_agg(a.privilege_type, ',' order by a.privilege_type), '')
          from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         where c.oid = 'public.admin_test_accounts'::regclass
           and a.grantee = case v_grantee when 'public' then 0 else (select r.oid from pg_roles r where r.rolname = v_grantee) end)
       is distinct from (case when v_grantee = 'service_role' then 'SELECT' else '' end) then
      raise exception '0285: % must hold %on admin_test_accounts', v_grantee, case when v_grantee = 'service_role' then 'exactly SELECT ' else 'no privilege ' end;
    end if;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where p.oid = 'public.admin_test_accounts_cap()'::regprocedure
                 and a.grantee = case v_grantee when 'public' then 0 else (select r.oid from pg_roles r where r.rolname = v_grantee) end) then
      raise exception '0285: % must hold no privilege on admin_test_accounts_cap()', v_grantee;
    end if;
  end loop;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.admin_test_accounts'::regclass) then
    raise exception '0285: row level security must be on for admin_test_accounts';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.admin_test_accounts'::regclass) then
    raise exception '0285: admin_test_accounts must have no policy';
  end if;
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.admin_test_accounts'::regclass and t.tgname = 'admin_test_accounts_cap' and t.tgenabled = 'O') then
    raise exception '0285: the cap trigger must exist and be enabled';
  end if;
  if pg_get_constraintdef((select c.oid from pg_constraint c where c.conname = 'admin_messages_segment_key_check' and c.conrelid = 'public.admin_messages'::regclass)) not like '%test_accounts%' then
    raise exception '0285: the segment_key constraint must allow test_accounts';
  end if;
  if pg_get_constraintdef((select c.oid from pg_constraint c where c.conname = 'admin_messages_segment_params_check' and c.conrelid = 'public.admin_messages'::regclass)) not like '%countries%'
     or pg_get_constraintdef((select c.oid from pg_constraint c where c.conname = 'admin_messages_segment_params_check' and c.conrelid = 'public.admin_messages'::regclass)) not like '%test_accounts%' then
    raise exception '0285: the segment_params constraint must keep countries and add test_accounts';
  end if;
  if (select p.prosrc from pg_proc p where p.oid = 'public.resolve_admin_segment(text, jsonb, uuid)'::regprocedure) not like '%no country set%'
     or (select p.prosrc from pg_proc p where p.oid = 'public.resolve_admin_segment(text, jsonb, uuid)'::regprocedure) not like '%admin_test_accounts%'
     or (select p.prosrc from pg_proc p where p.oid = 'public.resolve_admin_segment(text, jsonb, uuid)'::regprocedure) not like '%is_qa_account%' then
    raise exception '0285: resolve_admin_segment must carry the country rules, the test accounts arm and the QA exclusion';
  end if;
  if not has_function_privilege('service_role', 'public.resolve_admin_segment(text, jsonb, uuid)', 'execute')
     or has_function_privilege('anon', 'public.resolve_admin_segment(text, jsonb, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.resolve_admin_segment(text, jsonb, uuid)', 'execute') then
    raise exception '0285: resolve_admin_segment must be executable by the service role only';
  end if;
end
$$;
