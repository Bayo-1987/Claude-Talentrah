import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { ScoredJobLike } from "./compute-and-store";
import { refreshUsers, type CandidateCoverage, type CoverageMarker, type CoverageOptions, type ScorableJobPosting } from "./refresh-users";
import { COVERAGE_SAFETY_MARGIN_MS, MATCH_COVERAGE_VERSION } from "./coverage-version";
import { deleteRescoredBelowFloor, splitByFloor } from "./floor-persist";
import { freshnessFloorISO } from "@/lib/jobs/freshness";
import { chunkInList } from "@/lib/supabase/in-list";
import type { StructuredResume } from "@/lib/resume/types";
import { OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";

/**
 * send-latency-2 — the background scoring-refresh job docs/jobs-feed-
 * pagination.md's own "Step 2" scoped and deferred (2026-09-08): "the honest
 * scope for match_scores-backed ranked pagination is closer to a background
 * scoring/refresh job than a query change, and deserves its own design pass
 * rather than being folded into an egress fix."
 *
 * ── WHAT THIS DOES AND DOES NOT DO ──────────────────────────────────────
 *
 * Fills `match_scores` GAPS — (user, posting) pairs that have never been
 * scored, because the posting is newer than the user's last feed render, or
 * the user has never rendered a scored surface at all. It does NOT re-score
 * a pair that already has a row, even a stale one (a resume edit doesn't
 * retroactively invalidate old scores here) — that is a different, separate
 * problem from the coverage gap this job exists to close, and conflating
 * the two would make one run responsible for both "new posting arrived" and
 * "user changed their resume," with no way to tell from a stale row alone
 * which case it is.
 *
 * This does NOT flip the feed's own Recommended/External/Saved query over
 * to real `ORDER BY score DESC LIMIT/OFFSET` pagination — that is
 * deliberately separate, follow-on work. Coverage has to be reliably high
 * BEFORE that cutover is safe (the pagination doc's own reasoning: an
 * `INNER JOIN` drops every unscored posting, a `LEFT JOIN` sorts them to the
 * bottom indefinitely). This job is what makes coverage reliably high; the
 * query cutover is a second, later change once it demonstrably is.
 *
 * `computeMatchScore` is a pure, synchronous function with no LLM call
 * (confirmed by send-158's own investigation before building on it) — so
 * unlike every other cron job in this codebase's admin surface, this one has
 * no LLM-cost or quota concern at all. The real cost is DB round trips, not
 * money, which is what the two caps below actually bound.
 *
 * ── WHY A PLAIN PER-USER LOOP, NOT A SET-BASED SQL FUNCTION ──────────────
 *
 * The obvious more-scalable design is a single SQL query doing the
 * user × posting anti-join server-side (`NOT EXISTS` against match_scores'
 * own unique index). Deliberately not built that way: it needs a new
 * migration for no schema reason (this is application logic, not a
 * trust boundary — nothing here needs SECURITY DEFINER), and at TODAY's
 * real scale — 7 users with a base resume, a few hundred eligible postings
 * (docs/jobs-feed-pagination.md's own measured numbers) — a per-user loop
 * costs at most a few thousand simple, indexed queries per run, which is
 * nothing. This mirrors the exact shape `sendJobMatchDigest`
 * (src/lib/digest/send.ts) and `runMentorshipSweep`
 * (src/lib/mentorship/sweep.ts) already use for the same kind of
 * per-recipient cron work. If `usersConsidered` ever regularly approaches
 * MAX_USERS_PER_RUN, or `eligiblePostings` regularly approaches
 * MAX_ELIGIBLE_POSTINGS, that is the real signal this needs to become a
 * set-based query — not a schedule change or a bigger cap.
 *
 * ── A NARROW RACE, FOUND, THEN ACTUALLY FIXED NOT JUST DOCUMENTED ────────
 *
 * If a posting is deleted (the daily stale-posting sweep, or an employer's
 * own delete, send-160) between this job's board read and a user's write,
 * a naive batch upsert fails the WHOLE batch on one stale row. An earlier
 * version of this job called the shared `persistMatchScores`
 * (compute-and-store.ts), which deliberately logs rather than throws on
 * error (correct for ITS other callers, which have no response left to act
 * on a failure) — and reasoned that losing a whole batch here was
 * "self-healing," since the deleted posting drops out of the NEXT run's
 * eligible board by construction. That reasoning was too optimistic in
 * practice: running this job's own test suite alongside other
 * job_postings-fixture-churning suites hit this race often enough, in both
 * local runs and CI, to make the test suite itself unreliable — "self-heals
 * eventually" is a poor substitute for "actually works this run" when the
 * failure rate is that high.
 *
 * Fixed for real: `persistScoresOrRetryStale` (below) does the upsert
 * directly rather than through `persistMatchScores`, so it can SEE a
 * foreign-key violation, re-check which of the batch's postings still
 * exist, and retry with only the survivors — the common case (one stale
 * reference among many valid ones) now succeeds instead of losing
 * everything, and `summary.failed` only ever reports a genuine,
 * unrecovered failure rather than silently under-counting one.
 *
 * CORRECTION, found the hard way: an earlier version of this comment (and
 * of refresh-job.test.ts's own header) claimed this "does not reproduce in
 * CI, where every job gets its own exclusive, ephemeral database" — true at
 * the wrong granularity. CI does give each WORKFLOW JOB (Typecheck/lint/
 * unit vs. Playwright e2e) its own ephemeral database, but every test FILE
 * within that one job still runs against that SAME single database, in
 * parallel with every other file — the eligible-board query below hit
 * exactly this in a real CI run: `.limit(MAX_ELIGIBLE_POSTINGS)` with no
 * `.order()` let another test file's concurrently-open job_postings
 * fixtures silently push a just-inserted posting out of the returned page.
 * Fixed by ordering newest-first before the limit (see below) rather than
 * by narrowing the claim further — the underlying non-determinism was a
 * real bug regardless of which environment surfaced it first.
 */

export interface MatchScoreRefreshSummary {
  /** False only if a query this job cannot work around (the eligible-board fetch, or the candidate-user fetch) itself failed. */
  ok: boolean;
  eligiblePostings: number;
  usersConsidered: number;
  /** A candidate user whose match_scores already cover every eligible posting — the common case once this job has run a few times. */
  usersUpToDate: number;
  usersRefreshed: number;
  /** Rows written: one per (user, posting) pair. */
  postingsScored: number;
  /** Distinct postings that gained a score for at least one user. */
  distinctPostingsScored: number;
  failed: number;
  /** Users skipped without any database read because their scored-through marker was current (0287). */
  usersSkippedByMarker: number;
  /** Scored-through markers written this run (0287). */
  markersSaved: number;
  errors: Array<{ userId: string; message: string }>;
  /** False only when `shouldStop` (the post-ingest deadline) ended the run early; the rest is left to the next run. */
  complete: boolean;
  stoppedBy: "deadline" | null;
}

export interface MatchScoreRefreshOptions {
  /** Asked before each user; true stops the run on a user boundary (see refresh-users.ts). */
  shouldStop?: () => boolean;
}

/**
 * Bounded so one run cannot fan out unboundedly as the user base grows —
 * same reasoning and the same order of magnitude as
 * `sendJobMatchDigest`'s own MAX_RECIPIENTS_PER_RUN (500, src/lib/digest/
 * send.ts). Real headroom today: 7 users have a base resume.
 */
const MAX_USERS_PER_RUN = 500;

/** Log a capacity warning once the candidate-user query returns this fraction of MAX_USERS_PER_RUN. */
const USER_CAP_WARN_FRACTION = 0.8;

/**
 * Deliberately much larger than jobs/page.tsx's own RECOMMENDED_HARD_CAP
 * (2000), even though both exist for the same reason (production headroom
 * — the real board is 338-673 rows today, so either number is "pure
 * headroom, not a current-behavior change" against production alone). This
 * one has a second constraint the feed's cap does not: this repo's own
 * test suite creates open job_postings fixtures in 50+ files, all sharing
 * one database within a single CI workflow job (see the correction above,
 * and refresh-job.test.ts's own header) — at 2000, a real CI run's
 * peak concurrent fixture count was enough to push a just-inserted test
 * posting out of this query's page even with newest-first ordering, and
 * broke `main` directly. 20000 is still a real, meaningful cap (protects
 * against genuine unbounded growth at a scale far beyond anything this
 * product has hit), just large enough that CI's own test-fixture noise
 * can't realistically compete with it — not a number picked to make one
 * test pass, but the same "not a current-behavior change" reasoning
 * applied to BOTH real constraints on this query, not just production's.
 */
const MAX_ELIGIBLE_POSTINGS = 20_000;

/**
 * The scored-through skip (0287) is OFF (MATCH-SCORES-FLOOR-1 part 1b). The eligible read above returns at most the API's row limit, newest
 * first, so a posting can enter that window without any new stamp, and a current marker would then skip it for good. Every run gap-fills the
 * whole window again. The table, the stamps and their triggers stay and are unused.
 */
const COVERAGE_SKIP_ENABLED: boolean = false;

export type { ScorableJobPosting } from "./refresh-users";

/**
 * The org-verification gate, done by hand — same reason and same shape as
 * `filterListablePostings` (src/lib/digest/send.ts): this job reads through
 * the SERVICE ROLE client, which bypasses RLS entirely, so nothing here
 * automatically gets `organizations.verified` enforced the way the feed's
 * own session-scoped query does for free (0027/0109's own finding: a
 * DEFINER function — and by the same logic, a service-role read — silently
 * opts out of a policy unless it re-implements the check). An unlisted
 * posting is excluded earlier, at the SQL level (matching
 * `boardAggregateQuery`'s own `.or()` clause with no viewer-org exception —
 * this job has no single "viewer" to grant one to, the same reasoning
 * `filterListablePostings`'s own header gives for a digest email).
 *
 * Pure and exported so this is testable without a database, matching this
 * repo's own convention (`selectDigestJobs`, `filterListablePostings`,
 * `getJobShareVisibility`).
 */
export function filterScorablePostings(
  postings: ScorableJobPosting[],
  verifiedOrganizationIds: ReadonlySet<string>,
): ScorableJobPosting[] {
  return postings.filter((p) => p.organizationId === null || verifiedOrganizationIds.has(p.organizationId));
}

/**
 * The upsert, done directly here rather than via the shared
 * `persistMatchScores` (compute-and-store.ts) — that function deliberately
 * "logs rather than throws" (its own header: "no response left to fail"),
 * a correct contract for its OTHER callers (an `after()` cache write on the
 * feed, apply-time scoring) that genuinely have nothing left to do with a
 * failure. This job is different: it NEEDS to know whether a write actually
 * landed, because its own summary counts (usersRefreshed/postingsScored/
 * failed) are the only signal an operator has that the job is working —
 * silently swallowing a failed batch here means those counts lie.
 *
 * Confirmed live, repeatedly, that swallowing was actively hiding a real
 * failure: a posting deleted mid-run (see this file's own header, "A
 * NARROW, SELF-HEALING RACE") fails the WHOLE batch with a
 * `match_scores_job_posting_id_fkey` violation, and a caller that doesn't
 * see that error has no way to retry around it — usersRefreshed still
 * incremented, postingsScored still counted rows that were never written.
 * So: on a foreign-key violation specifically, re-check which of this
 * batch's postings still exist and retry with only those — the common case
 * (one stale reference among many valid ones) then succeeds instead of
 * losing everything, and the summary's `failed` count only ever reports a
 * REAL, unrecovered failure.
 */
/**
 * HOW THE WRITE BEHAVES UNDER OVERLAP (`mode`). Two score writers can run at the same time: the refresh at the end of an ingest run, a second
 * ingest run (GitHub Actions and the daily Vercel cron can land close together), the once-a-day 16:00 refresh, the rescore, a feed render.
 * A session-level advisory lock cannot serialise them (PostgREST pools connections; migration 0082 documents it) and a lease table would need a
 * migration, so the writes are made safe instead:
 *   - "insert-missing" (the gap-filling refresh): INSERT ... ON CONFLICT DO NOTHING. The refresh only ever wants pairs that have NO row, so if
 *     another writer inserted one in the meantime that row is kept, nothing is overwritten, and `persisted` / `insertedIds` count only the rows
 *     THIS call actually inserted, so two overlapping runs cannot double count what they wrote.
 *   - "overwrite" (everything else, e.g. the rescore, which exists to replace stale rows): the upsert it always was.
 * Every writer computes with the same code on the same inputs, so even an overwrite produces the same row.
 */
export type PersistMode = "insert-missing" | "overwrite";

export async function persistScoresOrRetryStale(
  admin: ReturnType<typeof createServiceRoleClient>,
  userId: string,
  scored: ScoredJobLike[],
  mode: PersistMode = "overwrite",
): Promise<{ persisted: number; ok: boolean; insertedIds?: string[] }> {
  // MATCH-SCORES-FLOOR-1 (floor-persist.ts): a score under the floor is written only for a protected pair. In "overwrite" mode, where an older row
  // may exist for a pair just re-scored, an unprotected pair under the floor has that row deleted. "insert-missing" never deletes: it only fills
  // pairs that have no row, and never touches one another writer got in first.
  const { keep, drop } = await splitByFloor(admin, userId, scored, "match-score-refresh");
  const written =
    keep.length > 0
      ? await writeScoreRows(admin, userId, keep, mode)
      : { persisted: 0, ok: true, ...(mode === "insert-missing" ? { insertedIds: [] as string[] } : {}) };
  if (!written.ok || mode !== "overwrite" || drop.length === 0) return written;
  const cleared = await deleteRescoredBelowFloor(admin, userId, drop.map((s) => s.job.id), "match-score-refresh");
  return cleared.ok ? written : { ...written, ok: false };
}

async function writeScoreRows(
  admin: ReturnType<typeof createServiceRoleClient>,
  userId: string,
  scored: ScoredJobLike[],
  mode: PersistMode,
): Promise<{ persisted: number; ok: boolean; insertedIds?: string[] }> {
  const rows = scored.map((s) => ({
    user_id: userId,
    job_posting_id: s.job.id,
    score: s.score,
    tier: s.tier,
    explanation: JSON.parse(JSON.stringify(s.explanation)),
    computed_at: new Date().toISOString(),
  }));

  const write = async (batch: typeof rows) => {
    if (mode === "overwrite") {
      const { error } = await admin.from("match_scores").upsert(batch, { onConflict: "user_id,job_posting_id" });
      return { error, insertedIds: undefined as string[] | undefined, persisted: batch.length };
    }
    // ON CONFLICT DO NOTHING: only the rows actually inserted come back.
    const { data, error } = await admin
      .from("match_scores")
      .upsert(batch, { onConflict: "user_id,job_posting_id", ignoreDuplicates: true })
      .select("job_posting_id");
    const insertedIds = (data ?? []).map((r) => r.job_posting_id);
    return { error, insertedIds, persisted: insertedIds.length };
  };

  const first = await write(rows);
  const error = first.error;
  if (!error) return { persisted: first.persisted, ok: true, ...(first.insertedIds ? { insertedIds: first.insertedIds } : {}) };

  if (error.code === "23503") {
    const ids = rows.map((r) => r.job_posting_id);
    // Chunked: `.in()` carries every id in the request URL, and the whole board (~370-390 ids) is over the
    // gateway's limit — one lookup for all of it was refused ("URI too long"), which lost the user's whole batch
    // (#577). A batch that fits in one chunk still makes exactly one lookup.
    const existingIds = new Set<string>();
    for (const chunk of chunkInList(ids)) {
      const { data: stillExist, error: existError } = await admin
        .from("job_postings")
        .select("id")
        .in("id", chunk);
      if (existError) {
        console.error(`[match-score-refresh] could not verify stale postings for ${userId}: ${existError.message}`);
        return { persisted: 0, ok: false };
      }
      for (const r of stillExist ?? []) existingIds.add(r.id);
    }
    const survivors = rows.filter((r) => existingIds.has(r.job_posting_id));
    if (survivors.length === 0) return { persisted: 0, ok: false };

    const retried = await write(survivors);
    const retryError = retried.error;
    if (retryError) {
      console.error(
        `[match-score-refresh] retry after filtering stale postings still failed for ${userId}: ${retryError.message}`,
      );
      return { persisted: 0, ok: false };
    }
    // Not an error, but not silent either: this is the only trace that the recovery path ran and worked.
    console.warn(
      `[match-score-refresh] recovered ${userId}: persisted ${retried.persisted} of ${rows.length} scores ` +
        `after dropping ${rows.length - survivors.length} stale posting(s) deleted mid-run`,
    );
    return { persisted: retried.persisted, ok: true, ...(retried.insertedIds ? { insertedIds: retried.insertedIds } : {}) };
  }

  console.error(`[match-score-refresh] could not persist ${rows.length} score(s) for ${userId}: ${error.message}`);
  return { persisted: 0, ok: false };
}

/**
 * The scored-through markers (0287) for this run's candidates, or `undefined` when they cannot be read. Failing open is deliberate: without
 * markers the run behaves as it did before 0287 (every pair with no row is evaluated, and anything under the floor is simply not written), which
 * costs time but is never wrong. The table is small (one row per user holding a base resume), so it is read whole, in pages, rather than with an
 * id list that would not fit in a URL.
 */
async function buildCoverage(
  admin: ReturnType<typeof createServiceRoleClient>,
  candidates: Array<{ userId: string; resumeId: string; resumeStamp: string }>,
  scoredThrough: string,
): Promise<CoverageOptions | undefined> {
  const markers = new Map<string, CoverageMarker>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("match_score_coverage")
      .select("user_id, scored_through, resume_id, resume_stamp, scoring_version")
      .order("user_id")
      .range(from, from + PAGE - 1);
    if (error) {
      console.error(`[match-score-refresh] could not read coverage markers; running without them: ${error.message}`);
      return undefined;
    }
    for (const r of data ?? []) {
      markers.set(r.user_id, {
        scoredThrough: r.scored_through,
        resumeId: r.resume_id,
        resumeStamp: r.resume_stamp,
        scoringVersion: r.scoring_version,
      });
    }
    if (!data || data.length < PAGE) break;
  }
  const byUser = new Map<string, CandidateCoverage>();
  for (const c of candidates) byUser.set(c.userId, { resumeId: c.resumeId, resumeStamp: c.resumeStamp, marker: markers.get(c.userId) ?? null });
  return {
    byUser,
    scoringVersion: MATCH_COVERAGE_VERSION,
    scoredThrough,
    async saveMarker(userId, marker) {
      try {
        const { error } = await admin.from("match_score_coverage").upsert(
          {
            user_id: userId,
            scored_through: marker.scoredThrough,
            resume_id: marker.resumeId,
            resume_stamp: marker.resumeStamp,
            scoring_version: marker.scoringVersion,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        );
        if (error) {
          console.error(`[match-score-refresh] could not save the coverage marker for ${userId}: ${error.message}`);
          return false;
        }
        return true;
      } catch (err) {
        console.error(`[match-score-refresh] could not save the coverage marker for ${userId}:`, err);
        return false;
      }
    },
  };
}

/**
 * The later of a posting's two stamps, as an ISO string, or `undefined` when either is missing or unreadable. `undefined` means "always look at
 * this posting" (refresh-users.ts), the safe direction: a posting whose stamp cannot be read is never skipped on the strength of one.
 */
export function postingStamp(createdAt: string | null | undefined, inputsChangedAt: string | null | undefined): string | undefined {
  const a = Date.parse(createdAt ?? "");
  const b = Date.parse(inputsChangedAt ?? "");
  if (Number.isNaN(a) || Number.isNaN(b)) return undefined;
  return new Date(Math.max(a, b)).toISOString();
}

export async function runMatchScoreRefreshJob(opts: MatchScoreRefreshOptions = {}): Promise<MatchScoreRefreshSummary> {
  const summary: MatchScoreRefreshSummary = {
    ok: true,
    eligiblePostings: 0,
    usersConsidered: 0,
    usersUpToDate: 0,
    usersRefreshed: 0,
    postingsScored: 0,
    distinctPostingsScored: 0,
    failed: 0,
    usersSkippedByMarker: 0,
    markersSaved: 0,
    errors: [],
    complete: true,
    stoppedBy: null,
  };

  const admin = createServiceRoleClient();
  // The marker's "through" time: taken BEFORE the board is read, less the margin (coverage-version.ts explains the margin).
  const scoredThrough = new Date(Date.now() - COVERAGE_SAFETY_MARGIN_MS).toISOString();

  // The whole eligible board, fetched ONCE per run — it's the same set for
  // every user this run considers, unlike match_scores coverage which is
  // per-user. Lightweight columns only (id/structured_jd/seniority/
  // organization_id), the same reasoning BOARD_AGGREGATE_COLUMNS already
  // documents in jobs/page.tsx: this never renders anything, so it has no
  // reason to carry a description or a salary range.
  // `.order()` before `.limit()` is load-bearing, not cosmetic: with no
  // explicit order, which rows a `.limit()` past the true row count returns
  // is whatever the query planner happens to scan first — observed live in
  // CI (a real, reproducible failure, not a one-off): a posting inserted
  // moments earlier in the SAME ephemeral database (many other test files'
  // own job_postings fixtures share it, this job's own "prove it" pass
  // originally assumed otherwise) was silently excluded once total open,
  // fresh-enough postings passed the cap. Ordering newest-first both fixes
  // that determinism gap AND is the more correct behaviour in production —
  // a hard cap should drop the STALEST rows within the freshness window
  // first, not an arbitrary scan-order slice of them.
  const { data: rawPostings, error: postingsError } = await admin
    .from("job_postings")
    .select("id, title, structured_jd, seniority, organization_id, created_at, score_inputs_changed_at")
    .eq("status", "open")
    .or(OPEN_UNEXPIRED_FILTER)
    // 0202: a superseded duplicate is hidden everywhere, so it is not scored either.
    .is("superseded_at", null)
    .gte("posted_at", freshnessFloorISO())
    .or("unlisted_at.is.null,admin_review_decision.eq.approved")
    .order("posted_at", { ascending: false })
    .limit(MAX_ELIGIBLE_POSTINGS);

  if (postingsError) {
    console.error(`[match-score-refresh] eligible-board query failed: ${postingsError.message}`);
    summary.ok = false;
    return summary;
  }

  const candidatePostings: ScorableJobPosting[] = (rawPostings ?? []).map((p) => ({
    id: p.id,
    title: p.title,
    structuredJd: p.structured_jd,
    seniority: p.seniority,
    organizationId: p.organization_id,
    stampedAt: postingStamp(p.created_at, p.score_inputs_changed_at),
  }));

  const organizationIds = Array.from(
    new Set(candidatePostings.map((p) => p.organizationId).filter((id): id is string => id !== null)),
  );

  let verifiedOrganizationIds = new Set<string>();
  if (organizationIds.length > 0) {
    const { data: orgs, error: orgError } = await admin
      .from("organizations")
      .select("id")
      .in("id", organizationIds)
      .eq("verified", true);
    if (orgError) {
      console.error(`[match-score-refresh] org-verification query failed: ${orgError.message}`);
      summary.ok = false;
      return summary;
    }
    verifiedOrganizationIds = new Set((orgs ?? []).map((o) => o.id));
  }

  const eligible = filterScorablePostings(candidatePostings, verifiedOrganizationIds);
  summary.eligiblePostings = eligible.length;
  if (eligible.length === 0) return summary;

  const { data: candidates, error: candidatesError } = await admin
    .from("resumes")
    .select("user_id, id, content_changed_at")
    .eq("is_base", true)
    .limit(MAX_USERS_PER_RUN);

  if (candidatesError) {
    console.error(`[match-score-refresh] candidate-user query failed: ${candidatesError.message}`);
    summary.ok = false;
    return summary;
  }

  summary.usersConsidered = candidates?.length ?? 0;
  // The candidate query is capped and unordered, so users past the cap are silently never refreshed. Real headroom
  // today is 7 users against 500; this is the early warning the header promises ("needs to become set-based").
  if (summary.usersConsidered >= Math.ceil(MAX_USERS_PER_RUN * USER_CAP_WARN_FRACTION)) {
    console.warn(
      `[match-score-refresh] ${summary.usersConsidered} candidate users has reached ` +
        `${Math.round(USER_CAP_WARN_FRACTION * 100)}% of MAX_USERS_PER_RUN (${MAX_USERS_PER_RUN}); users beyond the ` +
        `cap are never refreshed — this job needs to become set-based before it is hit`,
    );
  }

  const coverage = COVERAGE_SKIP_ENABLED
    ? await buildCoverage(
        admin,
        (candidates ?? []).map((c) => ({ userId: c.user_id, resumeId: c.id, resumeStamp: c.content_changed_at })),
        scoredThrough,
      )
    : undefined;

  const run = await refreshUsers(
    {
      async scoredPostingIds(userId) {
        const { data: existing, error: existingError } = await admin.from("match_scores").select("job_posting_id").eq("user_id", userId);
        if (existingError) throw new Error(existingError.message);
        return new Set((existing ?? []).map((r) => r.job_posting_id));
      },
      async loadBaseResume(userId) {
        const { data: resumeRow, error: resumeError } = await admin
          .from("resumes")
          .select("structured_content")
          .eq("user_id", userId)
          .eq("is_base", true)
          .maybeSingle();
        if (resumeError) throw new Error(resumeError.message);
        return resumeRow ? (resumeRow.structured_content as unknown as StructuredResume) : null;
      },
      // The gap-filler inserts what is MISSING and never overwrites a row another writer got in first (see PersistMode).
      persist: (userId, scored) => persistScoresOrRetryStale(admin, userId, scored, "insert-missing"),
    },
    eligible,
    (candidates ?? []).map((c) => c.user_id),
    { shouldStop: opts.shouldStop, ...(coverage ? { coverage } : {}) },
  );
  summary.usersUpToDate = run.usersUpToDate;
  summary.usersRefreshed = run.usersRefreshed;
  summary.postingsScored = run.postingsScored;
  summary.distinctPostingsScored = run.distinctPostingsScored;
  summary.failed = run.failed;
  summary.usersSkippedByMarker = run.usersSkippedByMarker;
  summary.markersSaved = run.markersSaved;
  summary.errors = run.errors;
  summary.complete = run.complete;
  summary.stoppedBy = run.stoppedBy;

  console.log(
    `[match-score-refresh] eligiblePostings=${summary.eligiblePostings} usersConsidered=${summary.usersConsidered} ` +
      `usersUpToDate=${summary.usersUpToDate} usersRefreshed=${summary.usersRefreshed} ` +
      `postingsScored=${summary.postingsScored} failed=${summary.failed} complete=${summary.complete} ` +
      `skippedByMarker=${summary.usersSkippedByMarker} markersSaved=${summary.markersSaved}`,
  );
  return summary;
}
