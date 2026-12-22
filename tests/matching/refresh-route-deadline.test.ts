/**
 * MATCH-SCORES-FLOOR-1: the 16:00 refresh route used to declare no `maxDuration` and hand the job no deadline, so its first pass after 0287 (every user
 * evaluated once, resumable per user) could outlive the platform's limit and be cut mid-user. It now declares the same ceiling the ingest route does
 * and passes the job a self-stop. This file pins both, as behaviour: what the route hands the job, and when that stop flips.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_CEILING_SECONDS, REFRESH_SELF_STOP_MS } from "@/lib/matching/post-ingest-refresh-limits";

const jobCalls = vi.hoisted(() => [] as Array<{ shouldStop?: () => boolean } | undefined>);
vi.mock("@/lib/matching/refresh-job", () => ({
  runMatchScoreRefreshJob: (opts?: { shouldStop?: () => boolean }) => {
    jobCalls.push(opts);
    return Promise.resolve({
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
    });
  },
}));

const CRON_VALUE = "cron-header-value-for-this-test";
const saved = process.env.CRON_SECRET;

beforeEach(() => {
  jobCalls.length = 0;
  process.env.CRON_SECRET = CRON_VALUE;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T16:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe("the 16:00 refresh route", () => {
  it("declares the platform ceiling as its maxDuration (a literal Next reads statically, checked against the shared constant)", async () => {
    const route = await import("@/app/api/admin/refresh-match-scores/route");
    expect(route.maxDuration).toBe(PLATFORM_CEILING_SECONDS);
  });

  it("hands the job a self-stop: false when the run starts, true once REFRESH_SELF_STOP_MS has passed", async () => {
    const { GET } = await import("@/app/api/admin/refresh-match-scores/route");
    const res = await GET(new Request("http://localhost/api/admin/refresh-match-scores", { headers: { authorization: `Bearer ${CRON_VALUE}` } }));
    expect(res.status).toBe(200);
    expect(jobCalls).toHaveLength(1);
    const stop = jobCalls[0]?.shouldStop;
    expect(typeof stop, "the route passed the job no deadline").toBe("function");
    expect(stop!()).toBe(false);
    vi.advanceTimersByTime(REFRESH_SELF_STOP_MS - 1);
    expect(stop!()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stop!()).toBe(true);
  });

  it("the self-stop leaves the platform room to finish and respond", () => {
    expect(REFRESH_SELF_STOP_MS).toBeLessThan(PLATFORM_CEILING_SECONDS * 1000);
  });

  it("a request without the secret never reaches the job", async () => {
    const { GET } = await import("@/app/api/admin/refresh-match-scores/route");
    const res = await GET(new Request("http://localhost/api/admin/refresh-match-scores"));
    expect(res.status).toBe(401);
    expect(jobCalls).toHaveLength(0);
  });
});
