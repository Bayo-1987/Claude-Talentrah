-- 0288 — FEEDBACK-WIDGET-1: answers to the one-question feedback card, and its switch.
--
-- ADDITIVE ONLY. One new table and one feature-flag row. It changes no existing table, row, function or policy (the existing `feedback` table and its page are untouched).
-- APPLY BEFORE the code merges: the account export reads this table, and the flag row is what the code looks for. With the flag off (as inserted) nothing is shown or written.
--
-- ── WHO CAN REACH IT ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Nobody but the server. Supabase grants ALL on every new table to `authenticated` by default, so every privilege is revoked from both client roles, row level
-- security is on with no policy, and only the service role is granted anything. A signed-in user writes through one server action, which checks the flag, the
-- input and a limit of 10 a day, and derives the account type and plan itself; a client insert grant would have gone round all of that.

create table public.feedback_card_responses (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  rating       smallint not null check (rating between 1 and 5),
  comment      text check (comment is null or char_length(comment) <= 1000),
  route        text not null check (char_length(route) <= 200 and route like '/%'),
  role         text not null check (role in ('seeker', 'employer')),
  plan         text not null check (char_length(plan) <= 60),
  device_class text not null check (device_class in ('phone', 'computer')),
  created_at   timestamptz not null default now()
);

comment on table public.feedback_card_responses is
  'FEEDBACK-WIDGET-1 (0288). Answers to the in-app feedback card. Service role only: written by src/lib/feedback-card/actions.ts, read by /admin/ratings and the account export; removed with the account.';

create index feedback_card_responses_created_idx on public.feedback_card_responses (created_at desc, id desc);
create index feedback_card_responses_user_idx on public.feedback_card_responses (user_id);

alter table public.feedback_card_responses enable row level security;
revoke all on public.feedback_card_responses from anon, authenticated;
grant select, insert, delete on public.feedback_card_responses to service_role;

insert into public.feature_flags (key, label, enabled) values
  ('feedback_card', 'Feedback card', false)
on conflict (key) do nothing;
