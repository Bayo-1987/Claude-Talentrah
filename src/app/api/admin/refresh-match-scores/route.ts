import { NextResponse } from "next/server";
import { runMatchScoreRefreshJob } from "@/lib/matching/refresh-job";
import { requireAdminSecret, requireCronSecret, internalError } from "@/lib/api/admin-auth";
import { REFRESH_SELF_STOP_MS } from "@/lib/matching/post-ingest-refresh-limits";

/**
 * MATCH-SCORES-FLOOR-1: this route used to declare no maxDuration and pass the job no deadline, so a run that outlived the platform's limit would have
 * been cut mid-user with nothing recorded. The first pass after 0287 evaluates every user once, which can be long, so the route now declares the
 * same ceiling the ingest route does (a literal: Next reads segment config statically) and hands the job a self-stop at REFRESH_SELF_STOP_MS from
 * its own start. The job stops on a user boundary and the scored-through marker is written per user, so the next run resumes where this one stopped.
 * tests/matching/refresh-route-deadline.test.ts pins the literal against PLATFORM_CEILING_SECONDS.
 */
export const maxDuration = 300;

/**
 * Trigger for the match-score refresh job (send-latency-2,
 * docs/jobs-feed-pagination.md's own "Step 2" — see refresh-job.ts's own
 * header for the full design). Not on any user-facing request path. Two
 * ways in, same shape as every other admin/cron route in this file's own
 * directory:
 *
 *  GET  — Vercel Cron. Schedule lives in vercel.json.
 *  POST — manual/admin on-demand run.
 *
 * Idempotent and safe under Vercel's best-effort, non-retried cron delivery
 * the same way runPassRenewalJob already is: a missed run just means
 * `match_scores` coverage catches up one run later than it would have, and
 * a duplicate run the same day costs a few no-op queries (every gap it
 * would have filled is already filled) rather than double-writing anything
 * — `persistMatchScores` is an upsert keyed on (user_id, job_posting_id).
 */

export async function GET(request: Request) {
  const denied = requireCronSecret(request);
  if (denied) return denied;
  return runAndRespond("cron");
}

export async function POST(request: Request) {
  const denied = requireAdminSecret(request);
  if (denied) return denied;
  return runAndRespond("manual");
}

async function runAndRespond(trigger: "cron" | "manual") {
  let summary;
  const startedAtMs = Date.now();
  try {
    summary = await runMatchScoreRefreshJob({ shouldStop: () => Date.now() - startedAtMs >= REFRESH_SELF_STOP_MS });
  } catch (err) {
    return internalError("match-score-refresh", err);
  }

  console.log(
    `[match-score-refresh] ${trigger} run: ok=${summary.ok} eligiblePostings=${summary.eligiblePostings} ` +
      `usersConsidered=${summary.usersConsidered} usersUpToDate=${summary.usersUpToDate} ` +
      `usersRefreshed=${summary.usersRefreshed} postingsScored=${summary.postingsScored} failed=${summary.failed} ` +
      `skippedByMarker=${summary.usersSkippedByMarker} markersSaved=${summary.markersSaved} complete=${summary.complete}`,
  );

  // A run whose eligible-board or candidate-user query itself failed
  // skipped an unknown number of users, so ok:false answers 500 — same
  // convention as pass-renewal's own route, so a scheduler's failure
  // alerting actually fires instead of seeing 200.
  return NextResponse.json({ summary }, { status: summary.ok ? 200 : 500 });
}
