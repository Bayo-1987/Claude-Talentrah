import { NextResponse } from "next/server";
import { ingestAllSources } from "@/lib/jobs/ingest";
import {
  closeExpiredInternalPostings,
  closeStaleExternalPostings,
  EXTERNAL_STALE_AFTER_HOURS,
} from "@/lib/jobs/expiry";
import { requireAdminSecret, requireCronSecret, internalError } from "@/lib/api/admin-auth";
import { sendProactiveMatchAlerts } from "@/lib/notifications/proactive-match-alert/send";
import { runMatchScoreRefreshJob } from "@/lib/matching/refresh-job";
import { redactError, runPostIngestRefresh } from "@/lib/matching/post-ingest-refresh";
import { STALE_SWEEP_LATEST_ROUTE_MS, STALE_SWEEP_MAX_MS } from "@/lib/jobs/stale-sweep-limits";

/** Literal on purpose (Next reads it statically): the Hobby maximum, valid on every plan. tests/matching/post-ingest-refresh-limits.test.ts pins it against the refresh's self-stop. */
export const maxDuration = 300;

/**
 * Trigger for the job aggregation pipeline. Not on any user-facing request
 * path. Two ways in, matching the shape the other two job-runner routes
 * already use:
 *
 *  GET  — cron, `Authorization: Bearer <CRON_SECRET>`. TWO schedules call
 *         this GET, on purpose, not one migrated to the other:
 *           - Vercel Cron, daily (vercel.json) — the original schedule, kept
 *             as a backstop that does not depend on GitHub Actions staying
 *             healthy.
 *           - GitHub Actions, every 3 hours
 *             (.github/workflows/ingest-jobs-3hourly.yml) — the founder chose
 *             this over a paid Vercel plan upgrade for higher-frequency cron.
 *             Same secret, same route, same auth check; the workflow file
 *             documents why the secret can never reach a log line.
 *         Both share `CRON_SECRET`, so this route cannot tell which one
 *         called it, which is deliberate — a run is a run, and ingestion
 *         plus both sweeps below are idempotent regardless of who triggered
 *         them or how close together two calls land.
 *  POST — manual/admin on-demand run.
 *
 * Cron delivery is best-effort and never retried. ingestAllSources is safe
 * under both a missed and a duplicated run: it upserts on a stable source +
 * external-id fingerprint, so a repeat run refreshes rows rather than
 * duplicating them, and a missed cycle is picked up by the next one — now as
 * little as 3 hours later rather than a full day.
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
  // The refresh's deadline is measured from here: ingestion, both sweeps and the alerts spend the route's budget first.
  const routeStartedAtMs = Date.now();
  try {
    /*
     * Runs BEFORE ingestion, and its failure is not allowed to cancel the run.
     *
     * Before, because an expired internal posting should not survive a run
     * just because a board timed out afterwards. Non-fatal, because these are
     * two unrelated jobs sharing a schedule: ingestion refreshes external
     * postings, this closes internal ones whose employer-set date passed, and
     * neither is a reason to skip the other. It rides this cron rather than
     * getting its own so there is one daily job-maintenance run, not two
     * schedules and two secrets to keep working.
     */
    let expiry: { closed: number; error?: string };
    try {
      const swept = await closeExpiredInternalPostings();
      expiry = { closed: swept.closed };
      if (swept.closed > 0) {
        console.log(
          `[job-expiry] closed ${swept.closed} internal posting(s) past their ` +
            `employer-set expiry: ${swept.ids.join(", ")}`,
        );
      }
    } catch (err) {
      // Logged, not swallowed silently — a sweep that stops working must not
      // look identical to a day with nothing to close.
      expiry = { closed: 0, error: err instanceof Error ? err.message : String(err) };
      console.error(`[job-expiry] sweep FAILED, continuing to ingestion:`, err);
    }

    /*
     * Captured BEFORE ingestion runs, not after. `sendProactiveMatchAlerts`
     * below identifies "this run's new postings" as `created_at >=
     * ingestStartedAt` — capturing the marker before the upsert guarantees
     * every row this run actually inserts has a `created_at` at or after it
     * (Postgres's own `now()` for the insert cannot predate a timestamp this
     * process already read), so no genuinely-new posting is ever missed.
     */
    const ingestStartedAt = new Date().toISOString();
    const results = await ingestAllSources();
    const total = results.reduce((n, r) => n + r.upserted, 0);
    const failed = results.filter((r) => r.error);

    /*
     * Runs AFTER ingestion, deliberately the opposite order from the internal
     * sweep above. `ingestAllSources` just bumped `last_checked_at` for every
     * posting its sources actually re-confirmed this run, so checking
     * staleness afterward means a row this very run reconfirmed can never be
     * closed and immediately reopened by the next line — running it first
     * would still be CORRECT (the upsert unconditionally sets `status:
     * "open"` for anything it sees), just a pointless close-then-reopen on
     * every row this run refreshes.
     */
    let staleSweep: { closed: number; pastDateClosed?: number; error?: string; remaining?: number };
    try {
      // Batched and time-boxed (see stale-sweep-limits): what does not fit is left, still eligible, for the next run.
      const sweepStartedAtMs = Date.now();
      const swept = await closeStaleExternalPostings(undefined, {
        shouldStop: () => Date.now() - sweepStartedAtMs >= STALE_SWEEP_MAX_MS || Date.now() - routeStartedAtMs >= STALE_SWEEP_LATEST_ROUTE_MS,
      });
      staleSweep = { closed: swept.closed };
      if (swept.pastDateClosed) staleSweep.pastDateClosed = swept.pastDateClosed;
      if (swept.closed > 0) {
        // The ids only when there are few: thousands would be one log line the platform cuts off. A bulk close is listed by its closed_at instead.
        console.log(
          `[job-expiry] closed ${swept.closed} external posting(s) not re-confirmed by any source in over ` +
            `${EXTERNAL_STALE_AFTER_HOURS}h, or external postings past their closing date${swept.closed <= 200 ? `: ${swept.ids.join(", ")}` : ""}`,
        );
      }
      for (const failure of swept.failures ?? []) {
        console.error(
          `[job-expiry] stale-external sweep FAILED: the ${failure.update} update stopped after closing ${failure.closedBefore}: ${failure.message}`,
        );
      }
      if (swept.failures) {
        // This response is printed into a public Actions log, so ids in a database message are taken out.
        staleSweep.error = swept.failures.map((failure) => `${failure.update}: ${redactError(failure.message)}`).join("; ");
      }
      if (swept.stoppedEarly) {
        console.log(
          `[job-expiry] stale-external sweep stopped at its time budget after closing ${swept.closed}; ` +
            `${swept.remaining ?? "an unknown number"} still eligible, left for the next run`,
        );
        if (swept.remaining !== undefined) staleSweep.remaining = swept.remaining;
      }
    } catch (err) {
      staleSweep = { closed: 0, error: err instanceof Error ? err.message : String(err) };
      console.error(`[job-expiry] stale-external sweep FAILED:`, err);
    }

    /*
     * send-138: Farah's proactive "exceptional match" alert. Runs LAST,
     * after both sweeps, for the same reason expiry runs first and staleness
     * runs last — this is a third, unrelated job riding the same schedule,
     * and its own failure must not cancel ingestion or either sweep, exactly
     * as neither of those may cancel each other.
     */
    let proactiveAlerts: { sent: number; error?: string };
    try {
      const alertSummary = await sendProactiveMatchAlerts(ingestStartedAt);
      proactiveAlerts = { sent: alertSummary.sent };
    } catch (err) {
      proactiveAlerts = { sent: 0, error: err instanceof Error ? err.message : String(err) };
      console.error(`[proactive-match-alert] run FAILED:`, err);
    }

    /*
     * The match-score refresh, LAST (owner's decision, option b; see src/lib/matching/post-ingest-refresh.ts for the why). A new posting has no
     * stored score, and a posting whose JD or seniority changed lost every user's score through trigger 0069, so without this the readers of
     * stored scores skipped them until the once-a-day 16:00 refresh. It runs after both sweeps (a closed posting is not scored) and after the
     * alerts (which compute their own scores and must not be starved), inside a deadline measured from this route's start, SKIPS itself when
     * ingest used most of the budget, and cannot throw: its failure never cancels or changes what ingestion reports.
     */
    const postIngestRefresh = await runPostIngestRefresh({
      routeStartedAtMs,
      ingestFinishedAtMs: Date.now(),
      now: () => Date.now(),
      refresh: ({ shouldStop }) => runMatchScoreRefreshJob({ shouldStop }),
      log: (line) => console.log(line),
    });

    /*
     * A run where every source failed used to answer 200.
     *
     * `ingestAllSources` catches per source and records the reason in
     * `results[].error`, which is right — one dead board must not stop the
     * others. But the reason then travelled only in a response body that
     * nothing reads: Vercel records the status code, the cron dashboard shows
     * 2XX, and a totally failed ingest is indistinguishable from a quiet day
     * with no new postings.
     *
     * That is the same shape as the four cleanup bugs found on 2026-08-26 —
     * a call that resolves without throwing, whose result is never checked, so
     * a real failure reads as success. Nothing had actually gone wrong here
     * (the 05:00 run that prompted this check turned out to be healthy), but
     * the instrument was incapable of telling us that, which is the defect.
     *
     * Partial failure stays 200: some sources succeeded and the run did useful
     * work. Only a total failure is a failed run.
     */
    console.log(
      `[job-ingest] ${trigger} run: sources=${results.length} upserted=${total} ` +
        `expired=${expiry.closed}${expiry.error ? ` (sweep failed: ${expiry.error})` : ""} ` +
        `staleClosed=${staleSweep.closed}${staleSweep.pastDateClosed ? ` (past date: ${staleSweep.pastDateClosed})` : ""}${staleSweep.error ? ` (sweep failed: ${staleSweep.error})` : ""} ` +
        `proactiveAlertsSent=${proactiveAlerts.sent}${proactiveAlerts.error ? ` (failed: ${proactiveAlerts.error})` : ""} ` +
        `failed=${failed.length}` +
        (failed.length ? ` — ${failed.map((r) => `${r.source}/${r.identifier}: ${r.error}`).join("; ")}` : ""),
    );

    if (failed.length > 0 && failed.length === results.length) {
      return NextResponse.json(
        { results, expiry, staleSweep, proactiveAlerts, postIngestRefresh, error: "every configured source failed" },
        { status: 500 },
      );
    }

    return NextResponse.json({ results, expiry, staleSweep, proactiveAlerts, postIngestRefresh });
  } catch (err) {
    // Previously unguarded: a throw from any single source produced an
    // unhandled rejection and a bare 500 with a framework stack, rather than
    // a logged error a scheduler can alert on.
    return internalError("job-ingest", err);
  }
}
