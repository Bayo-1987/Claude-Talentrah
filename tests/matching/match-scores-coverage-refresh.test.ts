/**
 * MATCH-SCORES-FLOOR-1, plan (b) item 2 and the marker half of item 7: how `refreshUsers` uses the scored-through marker.
 *
 * Pure: `refreshUsers` takes its three database ports, so every case here is a fake port and a hand-built marker. What is proven is the DECISION:
 * a pair the marker says was already evaluated is not evaluated again, and every kind of change that could make a skipped pair worth scoring
 * puts the user back in the queue.
 */
import { describe, expect, it, vi } from "vitest";
import { refreshUsers, type RefreshUsersDeps, type CandidateCoverage, type CoverageMarker, type CoverageOptions, type ScorableJobPosting } from "@/lib/matching/refresh-users";
import { MATCH_COVERAGE_VERSION, COVERAGE_SAFETY_MARGIN_MS } from "@/lib/matching/coverage-version";
import { postingStamp } from "@/lib/matching/refresh-job";
import type { StructuredResume } from "@/lib/resume/types";

const RESUME = { contact: { name: "Fixture" }, summary: "x", experience: [], education: [], skills: ["sql"] } as unknown as StructuredResume;
const T0 = "2026-12-10T10:00:00.000Z";
const BEFORE = "2026-12-09T10:00:00.000Z";
const AFTER = "2026-12-11T10:00:00.000Z";

const posting = (id: string, stampedAt?: string): ScorableJobPosting => ({
  id,
  title: "Role",
  structuredJd: { skills: ["aws", "docker", "kubernetes", "go"] },
  seniority: null,
  organizationId: null,
  ...(stampedAt ? { stampedAt } : {}),
});

function harness(opts: { stored?: string[]; marker?: Partial<CoverageMarker> | null; resume?: { id: string; stamp: string }; version?: number }) {
  const resume = opts.resume ?? { id: "r1", stamp: BEFORE };
  const marker: CoverageMarker | null =
    opts.marker === null
      ? null
      : { scoredThrough: T0, resumeId: "r1", resumeStamp: BEFORE, scoringVersion: MATCH_COVERAGE_VERSION, ...(opts.marker ?? {}) };
  const saved: Array<{ userId: string; marker: CoverageMarker }> = [];
  const persisted: string[][] = [];
  const deps = {
    scoredPostingIds: vi.fn(async () => new Set(opts.stored ?? [])),
    loadBaseResume: vi.fn(async () => RESUME),
    persist: vi.fn<RefreshUsersDeps["persist"]>(async (_u, scored) => {
      persisted.push(scored.map((s) => s.job.id));
      return { persisted: scored.length, ok: true, insertedIds: scored.map((s) => s.job.id) };
    }),
  };
  const byUser = new Map<string, CandidateCoverage>([["u1", { resumeId: resume.id, resumeStamp: resume.stamp, marker }]]);
  const coverage: CoverageOptions & { byUser: Map<string, CandidateCoverage> } = {
    byUser,
    scoringVersion: opts.version ?? MATCH_COVERAGE_VERSION,
    scoredThrough: "2026-12-11T09:55:00.000Z",
    saveMarker: async (userId, m) => {
      saved.push({ userId, marker: m });
      return true;
    },
  };
  return { deps, coverage, saved, persisted };
}

describe("a pair the marker says was evaluated is not evaluated again (plan (b)(2))", () => {
  it("current marker, no posting newer than it: the user is skipped with NO database read and NO scoring", async () => {
    const h = harness({});
    const r = await refreshUsers(h.deps, [posting("p1", BEFORE), posting("p2", T0)], ["u1"], { coverage: h.coverage });
    expect(r.usersSkippedByMarker).toBe(1);
    expect(r.usersUpToDate).toBe(1);
    expect(h.deps.scoredPostingIds).not.toHaveBeenCalled();
    expect(h.deps.loadBaseResume).not.toHaveBeenCalled();
    expect(h.persisted).toEqual([]);
    expect(h.saved).toEqual([]);
  });

  it("the same data WITHOUT a marker is what the old code did: every pair with no row is scored again", async () => {
    const h = harness({});
    const r = await refreshUsers(h.deps, [posting("p1", BEFORE), posting("p2", T0)], ["u1"]);
    expect(r.usersSkippedByMarker).toBe(0);
    expect(h.deps.loadBaseResume).toHaveBeenCalledTimes(1);
    expect(h.persisted).toEqual([["p1", "p2"]]);
  });

  it("a posting stamped after the marker is evaluated, and ONLY that posting", async () => {
    const h = harness({});
    const r = await refreshUsers(h.deps, [posting("old", BEFORE), posting("new", AFTER)], ["u1"], { coverage: h.coverage });
    expect(r.usersSkippedByMarker).toBe(0);
    expect(h.persisted).toEqual([["new"]]);
  });

  it("a posting whose stamp cannot be read is always evaluated (the safe direction)", async () => {
    const h = harness({});
    await refreshUsers(h.deps, [posting("unknown")], ["u1"], { coverage: h.coverage });
    expect(h.persisted).toEqual([["unknown"]]);
  });

  it("the marker is saved only after the user was evaluated, with the run's own snapshot time", async () => {
    const h = harness({ marker: null });
    await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(h.persisted).toEqual([["p1"]]);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0].marker).toEqual({ scoredThrough: "2026-12-11T09:55:00.000Z", resumeId: "r1", resumeStamp: BEFORE, scoringVersion: MATCH_COVERAGE_VERSION });
  });

  it("a user whose write failed is NOT marked, so the next run tries them again", async () => {
    const h = harness({ marker: null });
    h.deps.persist.mockResolvedValueOnce({ persisted: 0, ok: false });
    const r = await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(r.failed).toBe(1);
    expect(h.saved).toEqual([]);
  });

  it("a run stopped by its deadline leaves the users it did not reach unmarked (the first pass is resumable per user)", async () => {
    const h = harness({ marker: null });
    h.coverage.byUser.set("u2", { resumeId: "r2", resumeStamp: BEFORE, marker: null });
    let calls = 0;
    const r = await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1", "u2"], { coverage: h.coverage, shouldStop: () => calls++ >= 1 });
    expect(r.complete).toBe(false);
    expect(h.saved.map((s) => s.userId)).toEqual(["u1"]);
  });

  it("a user already up to date by their stored rows is marked too, so the next run can skip them", async () => {
    const h = harness({ marker: null, stored: ["p1"] });
    await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(h.persisted).toEqual([]);
    expect(h.saved).toHaveLength(1);
  });
});

describe("what puts a skipped user back in the queue (plan (b)(7), the marker resets)", () => {
  it("base resume CONTENT: a new content stamp means the marker no longer matches, so the user is evaluated in full", async () => {
    const h = harness({ resume: { id: "r1", stamp: AFTER } }); // the resume changed after the marker was written
    const r = await refreshUsers(h.deps, [posting("p1", BEFORE), posting("p2", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(r.usersSkippedByMarker).toBe(0);
    expect(h.persisted).toEqual([["p1", "p2"]]);
  });

  it("a different base resume (the user switched) is evaluated in full", async () => {
    const h = harness({ resume: { id: "r2", stamp: BEFORE } });
    await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(h.persisted).toEqual([["p1"]]);
  });

  it("the scoring version: a marker written under another version is evaluated in full", async () => {
    const h = harness({ version: MATCH_COVERAGE_VERSION + 1 });
    await refreshUsers(h.deps, [posting("p1", BEFORE)], ["u1"], { coverage: h.coverage });
    expect(h.persisted).toEqual([["p1"]]);
  });

  it("posting inputs (including the title): a posting stamped after the marker is evaluated even though its row once existed", async () => {
    const h = harness({ stored: ["p1"] });
    await refreshUsers(h.deps, [posting("p1", AFTER)], ["u1"], { coverage: h.coverage });
    // p1 already has a stored row, so nothing is missing and nothing is rescored here; the rescore of a changed posting is the job of the
    // existing trigger (0069), which deleted the row. What this proves is that the user was LOOKED AT rather than skipped.
    expect(h.deps.scoredPostingIds).toHaveBeenCalledTimes(1);
  });

  it("new postings by created_at: a posting created after the marker is evaluated (postingStamp takes the later of the two stamps)", () => {
    expect(postingStamp("2026-12-11T00:00:00Z", "2026-12-01T00:00:00Z")).toBe("2026-12-11T00:00:00.000Z");
    expect(postingStamp("2026-12-01T00:00:00Z", "2026-12-11T00:00:00Z")).toBe("2026-12-11T00:00:00.000Z");
  });

  it("an unreadable stamp means \"always look at it\", never \"skip it\"", () => {
    expect(postingStamp(undefined, "2026-12-11T00:00:00Z")).toBeUndefined();
    expect(postingStamp("2026-12-11T00:00:00Z", null)).toBeUndefined();
    expect(postingStamp("not a date", "2026-12-11T00:00:00Z")).toBeUndefined();
  });

  it("the safety margin is long enough to cover an in-flight ingest transaction, and is not zero", () => {
    expect(COVERAGE_SAFETY_MARGIN_MS).toBeGreaterThanOrEqual(60_000);
  });
});
