/**
 * THE APPLICATION FORM, CHECKED ON THE SERVER. An employer's posting can carry screening questions and one assessment; every
 * action that records an application for such a posting checks what was sent against them BEFORE it writes.
 *
 * One rule, kept in step with `submit_screening_answers` and `submit_assessment_response`, so that what passes here is not then
 * rejected after the application row exists. A required item must be answered, and an answer must be for one of this job's
 * questions.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { MAX_ASSESSMENT_FILES } from "@/lib/employer/assessment-document";
import { takesApplicationsOffPlatform } from "@/lib/jobs/posting-apply-email";
import { isLinkOutPosting } from "@/lib/jobs/link-out";
import { acceptsApplications } from "@/lib/jobs/posting-status-message";

export interface ScreeningAnswerInput {
  questionId: string;
  answerYesNo?: boolean;
  answerNumber?: number;
  answerText?: string;
}

/**
 * A candidate's file already uploaded via /api/jobs/assessment-response. `originalFilename` and `byteSize` travel with the path
 * because submit_assessment_response (0179) inserts the file row itself and needs both.
 */
export interface AssessmentResponseFileInput {
  path: string;
  originalFilename: string;
  byteSize: number;
}

/** A candidate's response to an assessment: text, and either up to MAX_ASSESSMENT_FILES files or a link. */
export interface AssessmentResponseInput {
  responseText?: string;
  responseFiles?: AssessmentResponseFileInput[];
  responseLink?: string;
}

/** Whether there is anything to hand to submit_assessment_response. */
export function hasAssessmentResponse(input: AssessmentResponseInput | undefined): input is AssessmentResponseInput {
  return !!input && !!(input.responseText || (input.responseFiles && input.responseFiles.length > 0) || input.responseLink);
}

export interface ApplicationForm {
  questions: Array<{ id: string; question_type: string; required: boolean }>;
  assessment: { required: boolean } | null;
}

/** Stages that mean the person has applied: the job page shows "Applied" for these, and no form. */
export const APPLIED_STAGES: ReadonlySet<string> = new Set(["applied", "interviewing", "offer", "hired"]);

/** Whether this card already records an application: an applied date (kept when it is later moved to Rejected or Archived), or a stage that means one. */
export const hasApplied = (row: { stage: string; applied_at: string | null } | null | undefined): boolean =>
  !!row && (row.applied_at !== null || APPLIED_STAGES.has(row.stage));

export const FORM_REQUIRED_MESSAGE = "This job has questions to answer. Apply from the job page.";
export const CLOSED_UNANSWERED_MESSAGE = "This job has closed and its questions were not answered, so it can't be marked as applied.";
export const FORM_CHANGED_MESSAGE = "This job's questions changed while you were applying. Answer the new ones and submit again.";
export const ANSWERS_NOT_SAVED_MESSAGE = "We couldn't save your answers, so your application hasn't been sent. Please try again.";
export const RESPONSE_NOT_SAVED_MESSAGE = "We couldn't save your assessment response, so your application hasn't been sent. Please try again.";
/** The database's own code for "a required item of this job's form is not stored", raised when a record would become applied. */
export const FORM_INCOMPLETE_ERROR_CODE = "AF001";
const UNANSWERED = "Please answer every required question before you apply.";
const NO_RESPONSE = "This job's assessment needs a response before you apply.";
const TOO_LONG = "One of your answers is over 2000 characters. Shorten it and submit again.";
const TOO_MANY = `Attach up to ${MAX_ASSESSMENT_FILES} files, or give a link, not both.`;
const MISMATCH = "What was sent doesn't match this job's form. Copy anything you want to keep, reload the page and try again.";

export interface JobForm extends ApplicationForm {
  /** The posting is applied for inside Talentrah, the only kind whose form is shown: not link-out, not by email, not on a company site. */
  inApp: boolean;
  /** It is open and not past its closing date. */
  accepting: boolean;
  /** The reader cannot see the posting, so nothing is known about its form. */
  hidden?: boolean;
}

const NO_FORM: JobForm = { inApp: false, accepting: false, questions: [], assessment: null };

/**
 * The job's screening questions and assessment, with whether they apply to it. null when that could not be read, and the caller
 * then refuses. A posting the reader cannot see has no form here.
 */
export async function readApplicationForm(client: SupabaseClient<Database>, jobId: string): Promise<JobForm | null> {
  const [posting, questions, assessment] = await Promise.all([
    client.from("job_postings").select("source_type, import_feed_id, apply_email, apply_link_kind, status, expires_at").eq("id", jobId).maybeSingle(),
    client.from("job_posting_screening_questions").select("id, question_type, required").eq("job_posting_id", jobId),
    client.from("job_posting_assessments").select("required").eq("job_posting_id", jobId).maybeSingle(),
  ]);
  const failed = (message: string) => {
    console.error(`[application-form] could not read the form for job ${jobId}: ${message}`);
    return null;
  };
  if (posting.error) return failed(posting.error.message);
  if (!posting.data) return { ...NO_FORM, hidden: true };
  if (isLinkOutPosting(posting.data) || takesApplicationsOffPlatform(posting.data)) return NO_FORM;
  const error = questions.error ?? assessment.error;
  if (error) return failed(error.message);
  return { inApp: true, accepting: acceptsApplications(posting.data), questions: questions.data ?? [], assessment: assessment.data ?? null };
}

export const hasRequiredItems = (form: ApplicationForm): boolean => form.questions.some((q) => q.required) || !!form.assessment?.required;

/** What an application already has stored for its job's form. */
export interface StoredForm {
  answers: Array<{ question_id: string; answer_yes_no: boolean | null; answer_number: number | null; answer_text: string | null }>;
  response: { response_text: string | null; response_link: string | null; files: number } | null;
}

/** null when it could not be read, and the caller then writes nothing further. */
export async function readStoredForm(client: SupabaseClient<Database>, applicationId: string): Promise<StoredForm | null> {
  const failed = (message: string) => {
    console.error(`[application-form] could not read what is stored for application ${applicationId}: ${message}`);
    return null;
  };
  const [answers, submission] = await Promise.all([
    client.from("application_screening_answers").select("question_id, answer_yes_no, answer_number, answer_text").eq("application_id", applicationId),
    client.from("application_assessment_submissions").select("id, response_text, response_link").eq("application_id", applicationId).maybeSingle(),
  ]);
  const error = answers.error ?? submission.error;
  if (error) return failed(error.message);
  if (!submission.data) return { answers: answers.data ?? [], response: null };
  const files = await client.from("application_assessment_response_files").select("id").eq("application_assessment_submission_id", submission.data.id);
  if (files.error) return failed(files.error.message);
  const { response_text, response_link } = submission.data;
  return { answers: answers.data ?? [], response: { response_text, response_link, files: files.data?.length ?? 0 } };
}

/** Every required question has a stored value of its own kind. */
export function answersCover(form: ApplicationForm, stored: StoredForm): boolean {
  const byQuestion = new Map(stored.answers.map((a) => [a.question_id, a]));
  return form.questions
    .filter((q) => q.required)
    .every((q) => {
      const a = byQuestion.get(q.id);
      if (!a) return false;
      if (q.question_type === "yes_no") return a.answer_yes_no !== null;
      if (q.question_type === "min_number") return a.answer_number !== null;
      return !!a.answer_text?.trim();
    });
}

/** A required assessment has a stored response with text, a link or a file. */
export function responseCovers(form: ApplicationForm, stored: StoredForm): boolean {
  if (!form.assessment?.required) return true;
  const r = stored.response;
  return !!r && !!(r.response_text?.trim() || r.response_link?.trim() || r.files > 0);
}

/** A string the database can store as it is: no NUL and no unpaired surrogate. */
const storable = (value: unknown): value is string => typeof value === "string" && !value.includes("\u0000") && !/\p{Surrogate}/u.test(value);
const filled = (value: string | undefined): boolean => !!value && value.trim() !== "";
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function answersProblem(form: ApplicationForm, answers: unknown): string | null {
  if (!Array.isArray(answers)) return MISMATCH;
  const questions = new Map(form.questions.map((q) => [q.id.toLowerCase(), q]));
  const answered = new Set<string>();
  const seen = new Set<string>();
  for (const answer of answers) {
    if (!record(answer) || typeof answer.questionId !== "string") return MISMATCH;
    const id = answer.questionId.toLowerCase();
    const question = questions.get(id);
    if (!question || seen.has(id)) return MISMATCH;
    seen.add(id);
    const { answerYesNo: yesNo, answerNumber: number, answerText: text } = answer;
    if (question.question_type === "yes_no") {
      if (typeof yesNo !== "boolean") return MISMATCH;
      answered.add(id);
    } else if (question.question_type === "min_number") {
      if (typeof number !== "number" || !Number.isFinite(number)) return MISMATCH;
      answered.add(id);
    } else {
      if (!storable(text)) return MISMATCH;
      const trimmed = text.trim();
      // Code points, which is what the database's char_length counts.
      if ([...trimmed].length > 2000) return TOO_LONG;
      if (trimmed) answered.add(id);
    }
  }
  return form.questions.some((q) => q.required && !answered.has(q.id.toLowerCase())) ? UNANSWERED : null;
}

function responseProblem(form: ApplicationForm, response: unknown, userId: string): string | null {
  if (response !== undefined && response !== null && !record(response)) return MISMATCH;
  const input = (response ?? undefined) as AssessmentResponseInput | undefined;
  const { responseText: text, responseLink: link, responseFiles } = input ?? {};
  if ((text !== undefined && !storable(text)) || (link !== undefined && !storable(link))) return MISMATCH;
  if (responseFiles !== undefined && !Array.isArray(responseFiles)) return MISMATCH;
  const files = responseFiles ?? [];
  if (!form.assessment) return hasAssessmentResponse(input) ? MISMATCH : null;
  if (files.length > 0 && link !== undefined) return TOO_MANY;
  if (files.length > MAX_ASSESSMENT_FILES) return TOO_MANY;
  for (const file of files) {
    if (!record(file) || !storable(file.path) || !file.path.startsWith(`${userId}/`) || !storable(file.originalFilename)) return MISMATCH;
    const size = file.byteSize;
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0 || size > 2_147_483_647) return MISMATCH;
  }
  if (form.assessment.required && !filled(text) && !filled(link) && files.length === 0) return NO_RESPONSE;
  return null;
}

/** Why this submission cannot be recorded, in words for the person, or null. `answers` and `response` are whatever the client sent. */
export function formProblem(form: ApplicationForm, answers: unknown, response: unknown, userId: string): string | null {
  return answersProblem(form, answers) ?? responseProblem(form, response, userId);
}
