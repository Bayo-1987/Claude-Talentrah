-- 0293: an application is marked applied only with the job's required items stored.
--
-- For an employer's job that takes applications here and has a required screening question or a required assessment, a record
-- counts as applied (an applied date, or the stage applied, interviewing, offer or hired) only when every required question has
-- a stored answer of its kind and a required assessment has a stored response: text, a link or an uploaded file. It holds for
-- every writer, and it is checked at the moment a record becomes applied, or an applied record moves to another job or account.
-- An application already made keeps its standing: its stage still moves after the employer adds a question.
--
-- APPLY AFTER the code that stores the form before marking a record applied is live. Roll this back before rolling that code back.
-- Additive: two functions and one trigger; no row, table, policy or grant on existing objects changes. Run the whole file in one transaction.

create function public.application_form_missing(p_user uuid, p_job uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.job_postings j
     where j.id = p_job and j.source_type = 'internal' and j.import_feed_id is null
       and nullif(btrim(j.apply_email), '') is null and j.apply_link_kind is null
       and (
         exists (
           select 1 from public.job_posting_screening_questions q
            where q.job_posting_id = j.id and q.required
              and not exists (
                select 1 from public.application_screening_answers a
                  join public.applications ap on ap.id = a.application_id
                 where ap.user_id = p_user and ap.job_posting_id = p_job and a.question_id = q.id
                   and case q.question_type
                         when 'yes_no' then a.answer_yes_no is not null
                         when 'min_number' then a.answer_number is not null
                         else coalesce(a.answer_text, '') ~ '\S'
                       end))
         or exists (
           select 1 from public.job_posting_assessments s
            where s.job_posting_id = j.id and s.required
              and not exists (
                select 1 from public.application_assessment_submissions sub
                  join public.applications ap on ap.id = sub.application_id
                 where ap.user_id = p_user and ap.job_posting_id = p_job and sub.job_posting_id = p_job
                   and (coalesce(sub.response_text, '') ~ '\S'
                        or coalesce(sub.response_link, '') ~ '\S'
                        or exists (
                          select 1 from public.application_assessment_response_files f
                            join storage.objects o on o.bucket_id = 'job-assessment-submissions' and o.name = f.file_path
                           where f.application_assessment_submission_id = sub.id))))
       ))
$$;

create function public.require_application_form() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  applied constant public.application_stage[] := array['applied', 'interviewing', 'offer', 'hired']::public.application_stage[];
  v_moved boolean;
  v_check boolean;
begin
  if new.job_posting_id is null then
    return null;
  end if;

  if tg_op = 'INSERT' then
    v_check := new.applied_at is not null or new.stage = any (applied);
  else
    v_moved := new.job_posting_id is distinct from old.job_posting_id or new.user_id is distinct from old.user_id;
    v_check := (new.applied_at is not null and (v_moved or old.applied_at is null))
            or (new.stage = any (applied) and (v_moved or (old.applied_at is null and not (old.stage = any (applied)))));
  end if;

  if v_check and public.application_form_missing(new.user_id, new.job_posting_id) then
    raise exception 'This job has required questions to answer before it can be marked applied.' using errcode = 'AF001';
  end if;
  return null;
end
$$;

revoke all on function public.application_form_missing(uuid, uuid) from public, anon, authenticated;
revoke all on function public.require_application_form() from public, anon, authenticated;

-- AFTER, not BEFORE: an upsert that updates a row is then judged as the update it is.
create trigger applications_require_form
  after insert or update of applied_at, stage, job_posting_id, user_id on public.applications
  for each row execute function public.require_application_form();
