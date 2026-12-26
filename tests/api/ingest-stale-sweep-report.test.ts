/**
 * What the ingest route does with the batched stale sweep (INGEST-SWEEP-BATCH): the time budget it hands the sweep, and what it says in the log and the response when an
 * update failed or the budget ran out. The response body is printed into a PUBLIC Actions log, so it carries counts, never ids. Real route, collaborators mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadModule } from "../support/load-module";

const state = vi.hoisted(() => ({
  ingestSeconds: 0,
  sweep: { closed: 0, ids: [] as string[] } as Record<string, unknown>,
  shouldStop: null as null | (() => boolean),
}));
vi.mock("@/lib/jobs/ingest", () => ({
  ingestAllSources: async () => {
    vi.advanceTimersByTime(state.ingestSeconds * 1000);
    return [{ source: "stub", identifier: "x", upserted: 3 }];
  },
}));
vi.mock("@/lib/jobs/expiry", () => ({
  EXTERNAL_STALE_AFTER_HOURS: 72,
  closeExpiredInternalPostings: async () => ({ closed: 0, ids: [] }),
  closeStaleExternalPostings: async (_now?: Date, opts?: { shouldStop?: () => boolean }) => {
    state.shouldStop = opts?.shouldStop ?? null;
    return state.sweep;
  },
}));
vi.mock("@/lib/notifications/proactive-match-alert/send", () => ({ sendProactiveMatchAlerts: async () => ({ sent: 0 }) }));
vi.mock("@/lib/matching/refresh-job", () => ({
  runMatchScoreRefreshJob: async () => ({ ok: true, usersRefreshed: 0, postingsScored: 0, distinctPostingsScored: 0, failed: 0, complete: true, stoppedBy: null }),
}));

const ADMIN_HEADER_VALUE = "test-admin-header-123";
const ID = "11111111-2222-4333-8444-555555555555";
let logs: string[];
let errors: string[];

async function runRoute() {
  const { POST } = await import("@/app/api/admin/ingest-jobs/route");
  const res = await POST(new Request("http://localhost/api/admin/ingest-jobs", { method: "POST", headers: { "x-admin-secret": ADMIN_HEADER_VALUE } }));
  expect(res.status).toBe(200);
  return res.json();
}

describe("ingest-jobs: the batched stale sweep", () => {
  const saved = process.env.INGEST_SECRET;
  beforeEach(() => {
    vi.useFakeTimers();
    state.ingestSeconds = 0;
    state.sweep = { closed: 0, ids: [] };
    state.shouldStop = null;
    logs = [];
    errors = [];
    process.env.INGEST_SECRET = ADMIN_HEADER_VALUE;
    delete process.env.ADMIN_API_SECRET;
    vi.spyOn(console, "log").mockImplementation((...args) => void logs.push(args.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args) => void errors.push(args.join(" ")));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (saved === undefined) delete process.env.INGEST_SECRET;
    else process.env.INGEST_SECRET = saved;
  });

  it("names the update that failed and how many it closed first, keeps the true count, and leaks no id", async () => {
    state.sweep = { closed: 400, ids: [ID], failures: [{ update: "manual-expired", closedBefore: 400, message: `canceling statement due to statement timeout (${ID})` }] };
    const body = await runRoute();
    expect(body.staleSweep.closed).toBe(400);
    expect(body.staleSweep.error).toContain("manual-expired: canceling statement due to statement timeout");
    expect(JSON.stringify(body.staleSweep)).not.toContain(ID);
    const line = errors.find((l) => l.startsWith("[job-expiry] stale-external sweep FAILED"));
    expect(line).toMatch(/manual-expired/);
    expect(line).toMatch(/400/);
    expect(logs.find((l) => l.startsWith("[job-ingest]"))).toContain("staleClosed=400 (sweep failed: manual-expired");
  });

  it("logs and returns the remaining count when the budget stopped it", async () => {
    state.sweep = { closed: 7000, ids: [], stoppedEarly: true, remaining: 1076 };
    const body = await runRoute();
    expect(body.staleSweep).toEqual({ closed: 7000, remaining: 1076 });
    expect(logs.find((l) => l.includes("stopped at its time budget"))).toContain("1076");
  });

  it("a large close is logged as a count, not thousands of ids; a small one still lists them", async () => {
    state.sweep = { closed: 201, ids: Array.from({ length: 201 }, () => ID) };
    await runRoute();
    expect(logs.find((l) => l.includes("closed 201 external posting(s)"))).not.toContain(ID);
    logs.length = 0;
    state.sweep = { closed: 1, ids: [ID] };
    await runRoute();
    expect(logs.find((l) => l.includes("closed 1 external posting(s)"))).toContain(ID);
  });

  it("hands the sweep its own time limit", async () => {
    const { STALE_SWEEP_MAX_MS } = await loadModule<{ STALE_SWEEP_MAX_MS: number }>("@/lib/jobs/stale-sweep-limits");
    await runRoute();
    expect(state.shouldStop, "the route must pass shouldStop").toBeTypeOf("function");
    // Fresh route: the answer flips exactly at the sweep's own limit.
    expect(state.shouldStop!()).toBe(false);
    vi.advanceTimersByTime(STALE_SWEEP_MAX_MS - 1);
    expect(state.shouldStop!()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(state.shouldStop!()).toBe(true);
  });

  it("after a long ingest the sweep is told to stop at once, so the alerts and the refresh keep their time", async () => {
    const { STALE_SWEEP_LATEST_ROUTE_MS } = await loadModule<{ STALE_SWEEP_LATEST_ROUTE_MS: number }>("@/lib/jobs/stale-sweep-limits");
    state.ingestSeconds = STALE_SWEEP_LATEST_ROUTE_MS / 1000;
    await runRoute();
    expect(state.shouldStop!()).toBe(true);
  });

  it("the limits leave room for the last statement and for the refresh inside the route's run time", async () => {
    const { STALE_SWEEP_MAX_MS, STALE_SWEEP_LATEST_ROUTE_MS } = await loadModule<{ STALE_SWEEP_MAX_MS: number; STALE_SWEEP_LATEST_ROUTE_MS: number }>("@/lib/jobs/stale-sweep-limits");
    const { REFRESH_SELF_STOP_MS, REFRESH_MIN_USEFUL_MS } = await loadModule<{ REFRESH_SELF_STOP_MS: number; REFRESH_MIN_USEFUL_MS: number }>("@/lib/matching/post-ingest-refresh-limits");
    const statementTimeoutMs = 8_000;
    expect(STALE_SWEEP_MAX_MS).toBeGreaterThanOrEqual(30_000);
    expect(STALE_SWEEP_LATEST_ROUTE_MS + statementTimeoutMs + REFRESH_MIN_USEFUL_MS).toBeLessThanOrEqual(REFRESH_SELF_STOP_MS);
  });
});
