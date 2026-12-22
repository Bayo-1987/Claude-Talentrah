import { computeMatchScore } from "./score";
import { prepareResumeSkills } from "./resume-skills";
import { getMatchTier } from "@/lib/match-tier";
import type { ScoredJobLike } from "./compute-and-store";
import type { StructuredResume } from "@/lib/resume/types";
import type { SeniorityLevel } from "@/lib/jobs/types";

/**
 * The per-user loop of the match-score refresh (refresh-job.ts), as a pure function over injected ports so it is tested without a database
 * (tests/matching/refresh-users.test.ts). Behaviour is the loop the job always had; what it gains is a DEADLINE, because the refresh now also
 * runs at the end of the ingest route (post-ingest-refresh.ts) inside that route's time budget:
 *
 *   - gap-driven: it scores exactly the (user, posting) pairs that have no stored row. That covers a NEW posting and a posting whose scores
 *     were deleted because its JD or seniority changed (trigger 0069); a second run scores nothing;
 *   - bounded: `shouldStop` is asked before EACH user, so it stops on a user boundary, never in the middle of one, and says
 *     `complete: false` / `stoppedBy: "deadline"`; a re-run (the daily 16:00 refresh, or the next ingest) does only what is left;
 *   - failure-isolated: one user's failure is counted and does not stop the others.
 */
export interface ScorableJobPosting {
  id: string;
  /** A2: the title is what the role-family check classifies. */
  title: string;
  structuredJd: unknown;
  seniority: SeniorityLevel | null;
  organizationId: string | null;
  /**
   * The later of the posting's `created_at` and `score_inputs_changed_at` (0287), as an ISO string: the last moment this posting became new, or
   * changed in a way that can move a score or its eligibility. Compared with a user's `scoredThrough`. Absent (older callers, tests): the posting
   * counts as newer than any marker, so it is always looked at.
   */
  stampedAt?: string;
}

/** What `match_score_coverage` holds for one user (0287). */
export interface CoverageMarker {
  scoredThrough: string;
  resumeId: string;
  resumeStamp: string;
  scoringVersion: number;
}

/** One candidate user's base resume (id and content stamp, read with the candidate list) and their stored marker, if any. */
export interface CandidateCoverage {
  resumeId: string;
  resumeStamp: string;
  marker: CoverageMarker | null;
}

/**
 * The scored-through marker, when the caller has one. Without it `refreshUsers` behaves exactly as it did before 0287: a pair is "missing" when
 * it has no row. WITH it, a pair with no row is skipped when the user's marker is current and the posting has not become new or changed since
 * `scoredThrough`: that is how a pair that scored under the floor (and so has no row) stays skipped.
 */
export interface CoverageOptions {
  byUser: ReadonlyMap<string, CandidateCoverage>;
  /** The code's `MATCH_COVERAGE_VERSION`. A marker written under any other value is not current. */
  scoringVersion: number;
  /** What this run evaluates through: its snapshot time, taken before the board was read, less the safety margin. */
  scoredThrough: string;
  /** Writes the user's marker. Called only after the user was fully evaluated. Returns false (and is logged by the caller) if it could not. */
  saveMarker(userId: string, marker: CoverageMarker): Promise<boolean>;
}

const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b);

/** A marker counts only if it was written for this scoring version, for this base resume, at this resume content. */
export function isMarkerCurrent(marker: CoverageMarker | null, ctx: { resumeId: string; resumeStamp: string }, scoringVersion: number): marker is CoverageMarker {
  return (
    marker !== null &&
    marker.scoringVersion === scoringVersion &&
    marker.resumeId === ctx.resumeId &&
    sameInstant(marker.resumeStamp, ctx.resumeStamp)
  );
}

export interface RefreshUsersDeps {
  /** The posting ids this user already has a stored score for. */
  scoredPostingIds(userId: string): Promise<Set<string>>;
  /** The user's base resume content, or null when it was deleted/unset since the candidate query. */
  loadBaseResume(userId: string): Promise<StructuredResume | null>;
  /** `insertedIds`, when given, are the postings THIS call actually inserted (an insert-if-absent writer); otherwise every scored posting counts. */
  persist(userId: string, scored: ScoredJobLike[]): Promise<{ persisted: number; ok: boolean; insertedIds?: string[] }>;
}

export interface RefreshUsersResult {
  usersUpToDate: number;
  usersRefreshed: number;
  /** Rows written: one per (user, posting) pair. */
  postingsScored: number;
  /** Distinct postings that gained a score for at least one user. */
  distinctPostingsScored: number;
  failed: number;
  /** Users skipped without a single database read because their marker was current and no posting had become new or changed (0287). */
  usersSkippedByMarker: number;
  /** Markers written this run. */
  markersSaved: number;
  /** A marker that could not be written: the user is still scored correctly, and is simply evaluated again next run. */
  markersFailed: number;
  errors: Array<{ userId: string; message: string }>;
  /** False only when `shouldStop` ended the run early. */
  complete: boolean;
  stoppedBy: "deadline" | null;
}

export async function refreshUsers(
  deps: RefreshUsersDeps,
  eligible: ScorableJobPosting[],
  userIds: string[],
  opts: { shouldStop?: () => boolean; coverage?: CoverageOptions } = {},
): Promise<RefreshUsersResult> {
  const result: RefreshUsersResult = {
    usersUpToDate: 0,
    usersRefreshed: 0,
    postingsScored: 0,
    distinctPostingsScored: 0,
    failed: 0,
    usersSkippedByMarker: 0,
    markersSaved: 0,
    markersFailed: 0,
    errors: [],
    complete: true,
    stoppedBy: null,
  };
  const touched = new Set<string>();

  for (const userId of userIds) {
    if (opts.shouldStop?.()) {
      result.complete = false;
      result.stoppedBy = "deadline";
      break;
    }
    try {
      const coverage = opts.coverage;
      const ctx = coverage?.byUser.get(userId);
      const stamp = async () => {
        if (!coverage || !ctx) return;
        const saved = await coverage.saveMarker(userId, {
          scoredThrough: coverage.scoredThrough,
          resumeId: ctx.resumeId,
          resumeStamp: ctx.resumeStamp,
          scoringVersion: coverage.scoringVersion,
        });
        if (saved) result.markersSaved++;
        else result.markersFailed++;
      };

      // THE MARKER (0287). A pair under the floor has no row, so "no row" alone can no longer mean "never scored". When this user's marker is
      // current, only a posting that became new or changed since `scoredThrough` can need a look, and when there is none the user is skipped
      // WITHOUT reading their stored ids or their resume.
      let candidates = eligible;
      if (coverage && ctx && isMarkerCurrent(ctx.marker, ctx, coverage.scoringVersion)) {
        const since = Date.parse(ctx.marker.scoredThrough);
        candidates = eligible.filter((p) => p.stampedAt === undefined || Date.parse(p.stampedAt) > since);
        if (candidates.length === 0) {
          result.usersUpToDate++;
          result.usersSkippedByMarker++;
          continue;
        }
      }

      // Cheap existence check BEFORE fetching this user's (potentially large) resume content: the common case is full coverage.
      const scoredIds = await deps.scoredPostingIds(userId);
      const missing = candidates.filter((p) => !scoredIds.has(p.id));
      if (missing.length === 0) {
        await stamp();
        result.usersUpToDate++;
        continue;
      }

      const resume = await deps.loadBaseResume(userId);
      // The base resume was deleted/unset since the candidate-user query: nothing to score against, not a failure.
      if (!resume) {
        result.usersUpToDate++;
        continue;
      }

      // Same three-line body as scoreJobs (compute-and-store.ts), not a call to it: this job only has the lightweight id/structured_jd/
      // seniority columns, not a full JobPosting row. computeMatchScore itself, the shared pure primitive, is untouched.
      const prepared = prepareResumeSkills(resume); // once for this user's run of jobs
      const scored: ScoredJobLike[] = missing.map((job) => {
        const structuredJd = job.structuredJd as { skills?: string[] } | null;
        const score = computeMatchScore(resume, structuredJd?.skills ?? [], job.seniority ?? undefined, job.title, prepared);
        return { job: { id: job.id }, score: score.score, tier: getMatchTier(score.score), explanation: score.explanation };
      });

      const written = await deps.persist(userId, scored);
      if (!written.ok) {
        result.failed++;
        result.errors.push({ userId, message: "could not persist scores (see server log)" });
        continue;
      }
      await stamp();
      result.usersRefreshed++;
      result.postingsScored += written.persisted;
      for (const id of written.insertedIds ?? scored.map((s) => s.job.id)) touched.add(id);
    } catch (err) {
      result.failed++;
      result.errors.push({ userId, message: err instanceof Error ? err.message : String(err) });
      console.error(`[match-score-refresh] failed for user ${userId}:`, err);
    }
  }

  result.distinctPostingsScored = touched.size;
  return result;
}
