import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { computeMatchScore } from "./score";
import { prepareResumeSkills } from "./resume-skills";
import { getMatchTier } from "@/lib/match-tier";
import { deleteRescoredBelowFloor, splitByFloor } from "./floor-persist";
import type { Database, Tables } from "@/lib/supabase/types";
import type { StructuredResume } from "@/lib/resume/types";
import type { MatchExplanation } from "./score";

// See skill-facet.ts's identical alias for why this is Omit, not the full row.
// closed_at (0102) omitted too — the feed query these callers all consume
// filters to status = 'open' and never selects it.
type JobPosting = Omit<Tables<"job_postings">, "description_preview" | "search_vector" | "closing_date_source" | "closed_at" | "unlisted_at" | "superseded_by" | "superseded_at" | "score_inputs_changed_at" | "banner_path" | "admin_review_decision" | "admin_review_note" | "admin_review_requested_at" | "admin_reviewed_at" | "admin_reviewed_by" | "claimed_by_organization_id" | "claimed_at" | "llm_enrichment_attempted_at" | "import_key" | "employer_closed_at" | "apply_link" | "apply_link_kind" | "apply_link_host">; // 0277: the career-site columns are never selected for scoring (type-only)

/**
 * What persistMatchScores actually needs to write one row — `job` only ever
 * has to identify WHICH job, not carry the rest of the posting. `ScoredJob`
 * below satisfies this structurally (its `job` is a full JobPosting, which
 * has an `id`), so the feed's own call site needs no change; a caller that
 * only has a job id in hand (computeAndStoreApplicationMatchScore below)
 * doesn't have to construct a fake full JobPosting just to call this.
 */
export interface ScoredJobLike {
  job: { id: string };
  score: number;
  tier: ReturnType<typeof getMatchTier>;
  /**
   * Already computed for the score and already written to the cache — exposed
   * so the card's Vet actions can answer from it without a model call. It was
   * being discarded on the way out, which is why "Am I a fit?" looked like it
   * needed new AI when it did not.
   */
  explanation: MatchExplanation;
}

/**
 * What scoring and ranking read of a posting, and nothing else: the feed ranks its whole window from narrow rows of exactly these fields
 * (src/lib/jobs/feed-window.ts) and only loads full cards for the page it shows.
 */
export type ScoringJob = Pick<JobPosting, "id" | "title" | "seniority" | "structured_jd" | "posted_at">;

export interface ScoredJob<J extends ScoringJob = JobPosting> extends ScoredJobLike {
  job: J;
}

/**
 * Computes match scores for a user against a set of jobs and upserts them
 * into match_scores as a cache (build-prompt §7: "computed score +
 * explanation breakdown per user↔job pair"). Cheap enough to run on every
 * feed load at Phase 1 scale — recomputing is the source of truth, the table
 * is a cache other reads (e.g. the Job Tracker) can use without recomputing.
 *
 * The CACHE WRITE goes through the service role, not the caller's client
 * (migration 0031). The score is this server's conclusion about a user, not
 * something the user supplies — and while the caller's client could write it
 * under the owner-only policy, so could the user, directly. Phase 2's
 * Auto-Apply is specced to gate on a match threshold, so a user-writable
 * score would be a user-writable trigger for applications sent in their name.
 *
 * The caller still passes its own client: it is what READ the jobs, and
 * keeping the read path on the user's session means RLS still decides which
 * postings they can be scored against (0027's verification gate, for one).
 * Only the write is elevated.
 *
 * THE WRITE IS NOT AWAITED (MATCH-SCORES-FLOOR-1 part 1b): the job page renders from the scores returned here, and the cache write, with the
 * floor's reads and deletes, runs in `after()`. So this can only be called while a request is being served.
 */
export async function computeAndStoreMatchScores(
  supabase: SupabaseClient<Database>,
  userId: string,
  resume: StructuredResume,
  jobs: JobPosting[],
): Promise<ScoredJob[]> {
  const scored = scoreJobs(resume, jobs);
  after(() => persistMatchScores(userId, scored));
  return scored;
}

/**
 * The scoring itself — pure, synchronous, no database.
 *
 * SPLIT OUT BECAUSE THE FEED WAS WAITING ON A WRITE IT DOES NOT READ. This
 * is the entire array `/jobs` renders, and it is complete before the upsert
 * below has even been issued: the cards, their scores and their
 * explanations all come from here. Awaiting the persistence before
 * rendering therefore held the response open for a write whose result never
 * reaches the page. `/jobs` now calls this directly and hands the
 * persistence to `after()`.
 *
 * Named `scoreJobs`, not `computeMatchScores`, to keep it clearly distinct
 * from `computeMatchScore` (singular) in ./score, which is the per-job
 * primitive this loops over.
 */
export function scoreJobs<J extends ScoringJob>(resume: StructuredResume, jobs: J[]): ScoredJob<J>[] {
  const prepared = prepareResumeSkills(resume); // once per window, here, never stored
  return jobs.map((job) => {
    const structuredJd = job.structured_jd as { skills?: string[] } | null;
    const result = computeMatchScore(
      resume,
      structuredJd?.skills ?? [],
      job.seniority ?? undefined,
      job.title,
      prepared,
    );
    return {
      job,
      score: result.score,
      tier: getMatchTier(result.score),
      explanation: result.explanation,
    };
  });
}

/** What one cache write did. A failure is counted here and logged, never thrown. */
export interface PersistResult {
  written: number;
  writeFailed: number;
  deleted: number;
  deleteFailed: boolean;
}

/**
 * Writes the cache. The elevated half — see the note on
 * `computeAndStoreMatchScores` above for why the write uses the service role
 * while the read that produced these jobs used the caller's session.
 *
 * SAFE TO RUN AFTER THE RESPONSE, and the reason is worth being precise
 * about, because "it's only a cache" is not on its own a good enough
 * argument when Auto-Apply gates on this table. Two things make it hold:
 * the scores written here are computed by this server from a resume and a
 * posting, so nothing a client said can reach them; and the one consumer
 * that must see them fresh — `scanAndQueue` — is sequenced after this call
 * inside the same `after()` callback rather than racing it. What a deferred
 * write does change is that a reader of `match_scores` DURING the same
 * request sees the previous visit's values; `/jobs` documents the two
 * places that applies (the promoted-slot join and the pending-queue count).
 *
 * Errors are logged and counted in the result, not thrown. In `after()` there
 * is no response left to fail, and an unhandled rejection there would be a
 * crash report for a cache miss.
 */
export async function persistMatchScores(userId: string, scored: ScoredJobLike[]): Promise<PersistResult> {
  const result: PersistResult = { written: 0, writeFailed: 0, deleted: 0, deleteFailed: false };
  if (scored.length === 0) return result;
  const admin = createServiceRoleClient();
  // MATCH-SCORES-FLOOR-1: a score under the floor is written only for a PROTECTED pair (an application or an Auto-Apply queue row exists), and an
  // older row for an unprotected pair that has just fallen under the floor is deleted. See floor-persist.ts.
  const { keep, drop } = await splitByFloor(admin, userId, scored);
  if (keep.length > 0) {
    const failed = (message: string) => {
      console.error(`[matching] could not persist ${keep.length} score(s) for ${userId}: ${message}`);
      result.writeFailed = keep.length;
    };
    try {
      const { error } = await admin.from("match_scores").upsert(
        keep.map((s) => ({
          user_id: userId,
          job_posting_id: s.job.id,
          score: s.score,
          tier: s.tier,
          explanation: JSON.parse(JSON.stringify(s.explanation)),
          computed_at: new Date().toISOString(),
        })),
        { onConflict: "user_id,job_posting_id" },
      );
      if (error) failed(error.message);
      else result.written = keep.length;
    } catch (err) {
      failed(err instanceof Error ? err.message : String(err));
    }
  }
  if (drop.length > 0) {
    // Errors are logged inside; there is no response left to fail here (see the note above).
    const cleared = await deleteRescoredBelowFloor(admin, userId, drop.map((s) => s.job.id), "matching");
    result.deleted = cleared.deleted;
    result.deleteFailed = !cleared.ok;
  }
  return result;
}

/**
 * Scores and caches ONE application's match at the moment it's created —
 * the guaranteed point at which a resume and a job posting exist together,
 * independent of whether the seeker ever viewed this job through a scored
 * surface first. `computeAndStoreMatchScores`/`scoreJobs` above only ever
 * run on the feed and the job detail page (send-158's own investigation:
 * `grep -rn computeMatchScore src/` before this change found exactly those
 * two call sites plus the proactive-match-alert notifier — no application
 * path scored anything), so a `match_scores` row for a given
 * (user_id, job_posting_id) pair was never guaranteed to exist by the time
 * someone actually applied. Called from `applyInAppAction`
 * (src/lib/applications/actions.ts), deferred via `after()` there for the
 * same reason that function already defers its ad-event and
 * country-default-event writes: a cache write must never hold up the Apply
 * click's own response.
 *
 * Reads `structured_jd`/`seniority` and the resume's `structured_content`
 * directly rather than accepting them as arguments, since the caller
 * (an `after()` callback, off the response path) has nothing to lose by
 * one more round trip and this keeps the scoring call sites' inputs
 * consistent — always freshly read, never a value that could have gone
 * stale between the apply click and this write.
 *
 * No new scoring logic: `computeMatchScore` itself is untouched (send-158's
 * own scope explicitly rules that out), and this is the exact same
 * (resume, jobSkills, jobSeniority) call `scoreJobs` already makes — it is
 * one applicant/job pair instead of one seeker against many jobs, not a
 * different function. Read back by `employer_job_applicants` (0154) for
 * the applicant-ranking surface, from the same `match_scores` table this
 * writes to — one cache, read in both directions, because the score is a
 * fact about the (resume, job) pair, not about which side asked for it.
 */
export async function computeAndStoreApplicationMatchScore(
  supabase: SupabaseClient<Database>,
  userId: string,
  jobId: string,
  resumeId: string,
): Promise<void> {
  const [{ data: resumeRow }, { data: jobRow }] = await Promise.all([
    supabase.from("resumes").select("structured_content").eq("id", resumeId).maybeSingle(),
    supabase.from("job_postings").select("structured_jd, seniority, title").eq("id", jobId).maybeSingle(),
  ]);

  if (!resumeRow || !jobRow) return;

  const structuredJd = jobRow.structured_jd as { skills?: string[] } | null;
  const result = computeMatchScore(
    resumeRow.structured_content as unknown as StructuredResume,
    structuredJd?.skills ?? [],
    jobRow.seniority ?? undefined,
    jobRow.title,
  );

  await persistMatchScores(userId, [
    { job: { id: jobId }, score: result.score, tier: getMatchTier(result.score), explanation: result.explanation },
  ]);
}
