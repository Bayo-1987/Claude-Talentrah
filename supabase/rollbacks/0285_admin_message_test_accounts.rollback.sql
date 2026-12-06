-- Rollback of 0285: restores 0280's resolve_admin_segment and both constraints, then drops the trigger, its function and the table.
-- REFUSES while any message uses the key test_accounts (it could not satisfy the narrower key list, and deleting messages is not this file's call). Idempotent where 0285 was never applied.
set local lock_timeout = '3s';

do $$
begin
  if exists (select 1 from public.admin_messages where segment_key = 'test_accounts') then
    raise exception '0285 rollback: a message uses the test_accounts audience; resolve those messages first';
  end if;
end
$$;

alter table public.admin_messages drop constraint if exists admin_messages_segment_params_check;
alter table public.admin_messages add constraint admin_messages_segment_params_check check (
  jsonb_typeof(segment_params) = 'object'
  and (segment_params - array['days', 'since', 'country', 'countries']) = '{}'::jsonb
  and (not (segment_params ? 'countries') or jsonb_typeof(segment_params -> 'countries') = 'array')
);
alter table public.admin_messages drop constraint if exists admin_messages_segment_key_check;
alter table public.admin_messages add constraint admin_messages_segment_key_check check (segment_key in ('everyone', 'seekers', 'employers', 'verified_employers', 'inactive_seekers', 'signed_up_since', 'country', 'self_test'));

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
  if p_key is null or p_key not in ('everyone', 'seekers', 'employers', 'verified_employers', 'inactive_seekers', 'signed_up_since', 'country', 'self_test') then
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
           else false
         end
   order by p.id;
end
$segment$;

revoke all on function public.resolve_admin_segment(text, jsonb, uuid) from public, anon, authenticated, service_role;
grant execute on function public.resolve_admin_segment(text, jsonb, uuid) to service_role;

-- The table first: dropping it drops its trigger (and `drop trigger if exists ... on <table>` itself fails when the table is already gone, which would make a second run an error).
drop table if exists public.admin_test_accounts;
drop function if exists public.admin_test_accounts_cap();
