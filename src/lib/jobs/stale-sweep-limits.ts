/**
 * How long the ingest route lets the batched stale sweep run (closeStaleExternalPostings). What runs before it in the same request: the internal expiry sweep and the
 * whole ingest; what runs after it: the proactive alerts and the match-score refresh, which stops at REFRESH_SELF_STOP_MS from the route's start and is skipped when too
 * little of that is left. The route's maxDuration is 300 s and the scheduled caller waits 330 s (.github/workflows/ingest-jobs-3hourly.yml).
 *
 * Whichever limit is reached first stops the sweep after the batch in flight; the next run takes the rest. Each update still closes at least one batch per run, so a
 * long ingest cannot starve it. Pinned against the refresh's limits by tests/api/ingest-stale-sweep-report.test.ts.
 */
export const STALE_SWEEP_MAX_MS = 90_000;

/** No new batch once the route has run this long. It leaves one 8 s statement and the refresh's minimum inside REFRESH_SELF_STOP_MS. */
export const STALE_SWEEP_LATEST_ROUTE_MS = 180_000;
