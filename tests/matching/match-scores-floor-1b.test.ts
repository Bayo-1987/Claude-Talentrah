/**
 * MATCH-SCORES-FLOOR-1 part 1b. The fake enforces the API's per-request row limit, for every read including the protected-pair reads.
 *
 * (a) a posting that enters the refresh window with no new stamp is scored on the next run, although the user's marker is current;
 * (b) the statements a writer sends are bounded whatever the user already has stored: no stored-id read, deletes by key, at most 10;
 * (d) a protected pair keeps its row;
 * A1: the protected set is two reads by user only, with an exact count; an error or a short answer means nothing is deleted;
 * A2: nothing under the floor is written except a protected pair, and a failed write or delete is logged and counted, never thrown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeMatchDb, type Row } from "../support/fake-match-db";

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => holder.client }));

import { persistMatchScores, type ScoredJobLike } from "@/lib/matching/compute-and-store";
import { runMatchScoreRefreshJob } from "@/lib/matching/refresh-job";
import { computeMatchScore } from "@/lib/matching/score";
import { MATCH_COVERAGE_VERSION } from "@/lib/matching/coverage-version";
import { MATCH_SCORE_FLOOR, getMatchTier } from "@/lib/match-tier";
import type { StructuredResume } from "@/lib/resume/types";

const USER = "user-1";
const job = (i: number) => `job-${String(i).padStart(6, "0")}`;
const scored = (id: string, score: number): ScoredJobLike => ({
  job: { id },
  score,
  tier: getMatchTier(score),
  explanation: { matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" } as unknown as ScoredJobLike["explanation"],
});
const storedRow = (id: string, score = 85): Row => ({ user_id: USER, job_posting_id: id, score });
const applicationRow = (id: string | null): Row => ({ user_id: USER, job_posting_id: id });
const rowFor = (db: ReturnType<typeof makeFakeMatchDb>, id: string) => db.tables.match_scores.find((r) => r.user_id === USER && r.job_posting_id === id);

function use(options: Parameters<typeof makeFakeMatchDb>[0]) {
  const db = makeFakeMatchDb(options);
  holder.client = db.client;
  return db;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

// ── (a) the entrant ──────────────────────────────────────────────────────────────────────────────────────

describe("(a) a posting that enters the window with no new stamp", () => {
  const OLD = "2026-12-01T00:00:00.000Z";
  const resume = {
    contact: {},
    experience: [],
    education: [],
    projects: [],
    certifications: [],
    skills: ["sql", "python", "tableau", "excel"],
  } as unknown as StructuredResume;
  const fits = { skills: ["sql", "python", "tableau", "excel"] };
  const doesNot = { skills: ["welding", "forklift", "plumbing", "carpentry"] };

  it("is scored on the next run, although the user's marker is current", async () => {
    // The precondition the whole case rests on: the entrant scores at or above the floor (so it gets a row), the rest below it.
    expect(computeMatchScore(resume, fits.skills, undefined, "Analyst").score).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
    expect(computeMatchScore(resume, doesNot.skills, undefined, "Analyst").score).toBeLessThan(MATCH_SCORE_FLOOR);

    // 1,001 open postings, newest first; the oldest is one past the window. All were stamped long before the marker.
    const newest = Date.now() - 1000;
    const postings: Row[] = Array.from({ length: 1001 }, (_, i) => ({
      id: job(i),
      title: "Analyst",
      structured_jd: i === 1000 ? fits : doesNot,
      seniority: null,
      organization_id: null,
      status: "open",
      superseded_at: null,
      posted_at: new Date(newest - i * 1000).toISOString(),
      created_at: OLD,
      score_inputs_changed_at: OLD,
    }));
    const db = use({
      tables: {
        job_postings: postings,
        resumes: [{ user_id: USER, id: "resume-1", is_base: true, content_changed_at: OLD, structured_content: resume }],
        match_score_coverage: [
          { user_id: USER, scored_through: new Date().toISOString(), resume_id: "resume-1", resume_stamp: OLD, scoring_version: MATCH_COVERAGE_VERSION },
        ],
        match_scores: [],
        applications: [],
        auto_apply_queue: [],
      },
    });

    await runMatchScoreRefreshJob();
    expect(rowFor(db, job(1000)), "outside the window: not scored").toBeUndefined();

    // The newest posting closes; the 1,001st moves into the window. Nothing restamps it.
    db.tables.job_postings[0].status = "closed";
    const summary = await runMatchScoreRefreshJob();
    expect(rowFor(db, job(1000)), "the entrant was never scored").toBeDefined();
    expect(summary.postingsScored).toBe(1);
  });
});

// ── (b) statement counts ─────────────────────────────────────────────────────────────────────────────────

describe("(b) the statements one write sends are bounded, whatever is already stored", () => {
  const cases = [0, 2000, 12638].flatMap((stored) => [0, 400, 2000].map((pairs) => ({ stored, pairs })));

  it.each(cases)("$stored stored rows, $pairs re-scored pairs under the floor", async ({ stored, pairs }) => {
    const db = use({
      tables: { match_scores: Array.from({ length: stored }, (_, i) => storedRow(job(i))), applications: [], auto_apply_queue: [] },
    });

    await persistMatchScores(USER, Array.from({ length: pairs }, (_, i) => scored(job(i), 20)));

    expect(db.of("select", "match_scores"), "stored ids must not be read").toHaveLength(0);
    expect(db.of("select", "applications").length + db.of("select", "auto_apply_queue").length).toBe(pairs > 0 ? 2 : 0);
    const deletes = db.of("delete", "match_scores");
    expect(deletes).toHaveLength(Math.ceil(pairs / 200));
    expect(deletes.every((d) => (d.size ?? 0) <= 200)).toBe(true);
    expect(db.of("upsert", "match_scores")).toHaveLength(0);
    expect(db.statements).toHaveLength((pairs > 0 ? 2 : 0) + Math.ceil(pairs / 200));
    // By key: exactly the re-scored pairs that had a row are gone.
    expect(db.tables.match_scores).toHaveLength(stored - Math.min(stored, pairs));
  });

  it("never sends more than 10 delete statements, even for more pairs than the feed ranks", async () => {
    const db = use({ tables: { match_scores: [], applications: [], auto_apply_queue: [] } });
    await persistMatchScores(USER, Array.from({ length: 2600 }, (_, i) => scored(job(i), 20)));
    expect(db.of("delete", "match_scores")).toHaveLength(10);
  });
});

// ── (d) protected pairs ──────────────────────────────────────────────────────────────────────────────────

describe("(d) a protected pair keeps its row", () => {
  it("is updated to the current score under the floor, while an unprotected one is deleted", async () => {
    const db = use({
      tables: { match_scores: [storedRow("applied"), storedRow("queued"), storedRow("plain")], applications: [applicationRow("applied"), applicationRow(null)], auto_apply_queue: [{ user_id: USER, job_posting_id: "queued" }] },
    });
    await persistMatchScores(USER, [scored("applied", 40), scored("queued", 41), scored("plain", 40)]);
    expect(rowFor(db, "applied")?.score).toBe(40);
    expect(rowFor(db, "queued")?.score).toBe(41);
    expect(rowFor(db, "plain")).toBeUndefined();
  });

  // What #1066 does, kept (item 6): a protected pair with no row yet gets one, under the floor.
  it("gets a row under the floor when it has none yet", async () => {
    const db = use({ tables: { match_scores: [], applications: [applicationRow("applied")], auto_apply_queue: [] } });
    await persistMatchScores(USER, [scored("applied", 12), scored("plain", 12)]);
    expect(rowFor(db, "applied")?.score).toBe(12);
    expect(rowFor(db, "plain")).toBeUndefined();
  });

  it("keeps its row when the user has more applications than one request returns", async () => {
    const applications = Array.from({ length: 600 }, (_, i) => applicationRow(job(i)));
    const db = use({ rowLimit: 500, tables: { match_scores: [storedRow(job(550))], applications, auto_apply_queue: [] } });
    await persistMatchScores(USER, [scored(job(550), 40)]);
    expect(rowFor(db, job(550)), "a protected pair beyond the row limit lost its row").toBeDefined();
  });
});

// ── A1: the protected reads ──────────────────────────────────────────────────────────────────────────────

describe.each([1000, 500])("A1: the protected reads at a row limit of %i", (rowLimit) => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => applicationRow(`applied-${i}`));
  const base = () => ({ match_scores: [storedRow("plain"), storedRow("applied-0")], applications: many(1), auto_apply_queue: [] as Row[] });
  const write = () => persistMatchScores(USER, [scored("plain", 20), scored("applied-0", 20), scored("new", 20)]);
  const expectNothingDeleted = (db: ReturnType<typeof makeFakeMatchDb>) => {
    expect(db.of("delete", "match_scores")).toHaveLength(0);
    expect(rowFor(db, "plain")?.score, "an unreadable protected set must leave the row alone").toBe(85);
    expect(rowFor(db, "new"), "nothing under the floor is written for a pair not known to be protected").toBeUndefined();
  };

  it("are two reads by user only, each with an exact count and no id list", async () => {
    const db = use({ rowLimit, tables: base() });
    await write();
    const reads = [...db.of("select", "applications"), ...db.of("select", "auto_apply_queue")];
    expect(reads).toHaveLength(2);
    for (const r of reads) {
      expect(r.columns).toBe("job_posting_id");
      expect(r.countExact).toBe(true);
      expect(r.filters).toEqual([["eq", "user_id"]]);
    }
  });

  it.each(["applications", "auto_apply_queue"])("delete nothing when the %s read errors", async (table) => {
    const db = use({ rowLimit, fail: [`select ${table}`], tables: base() });
    await write();
    expectNothingDeleted(db);
  });

  it.each(["applications", "auto_apply_queue"])("delete nothing when the %s read returns fewer rows than its count", async (table) => {
    const tables = { ...base(), [table]: many(rowLimit + 1) };
    const db = use({ rowLimit, tables });
    await write();
    expectNothingDeleted(db);
  });

  it("still write the pairs that are known to be protected when the answer is short", async () => {
    const db = use({ rowLimit, tables: { ...base(), applications: many(rowLimit + 1) } });
    await write();
    expect(rowFor(db, "applied-0")?.score).toBe(20);
  });

  it("delete as usual when the answer is exactly the row limit (complete)", async () => {
    const db = use({ rowLimit, tables: { ...base(), applications: many(rowLimit) } });
    await write();
    expect(rowFor(db, "plain")).toBeUndefined();
    expect(rowFor(db, "applied-0")?.score).toBe(20);
  });
});

// ── A2: errors are logged and counted, never thrown ──────────────────────────────────────────────────────

describe("A2: a failed write or delete", () => {
  const tables = () => ({ match_scores: [storedRow("low")], applications: [], auto_apply_queue: [] });
  const write = () => persistMatchScores(USER, [scored("high", 80), scored("low", 20)]);

  it("is counted and logged when the upsert is refused", async () => {
    use({ fail: ["upsert match_scores"], tables: tables() });
    await expect(write()).resolves.toMatchObject({ writeFailed: 1, deleteFailed: false });
    expect(console.error).toHaveBeenCalled();
  });

  it("is counted and logged when the delete is refused", async () => {
    use({ fail: ["delete match_scores"], tables: tables() });
    await expect(write()).resolves.toMatchObject({ written: 1, deleteFailed: true });
    expect(console.error).toHaveBeenCalled();
  });

  it.each(["upsert match_scores", "delete match_scores", "select applications"])("never reaches the caller when %s throws", async (what) => {
    use({ throws: [what], tables: tables() });
    await expect(write()).resolves.toBeDefined();
    expect(console.error).toHaveBeenCalled();
  });

  const boardTables = () => ({
    job_postings: ["a", "b", "c"].map((id) => ({
      id,
      title: "Welder",
      structured_jd: { skills: ["welding", "forklift", "plumbing", "carpentry"] },
      seniority: null,
      organization_id: null,
      status: "open",
      superseded_at: null,
      posted_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      score_inputs_changed_at: new Date().toISOString(),
    })),
    resumes: [
      {
        user_id: USER,
        id: "resume-1",
        is_base: true,
        content_changed_at: "2026-12-01T00:00:00.000Z",
        structured_content: { contact: {}, experience: [], education: [], projects: [], certifications: [], skills: ["sql"] },
      },
    ],
    match_score_coverage: [],
    match_scores: [],
    applications: [applicationRow("b")],
    auto_apply_queue: [],
  });

  it("the refresh writes only the protected pair of those under the floor", async () => {
    const db = use({ tables: boardTables() });
    const summary = await runMatchScoreRefreshJob();
    expect(db.tables.match_scores.map((r) => r.job_posting_id)).toEqual(["b"]);
    expect(summary).toMatchObject({ postingsScored: 1, failed: 0 });
    expect(db.tables.match_score_coverage, "the marker is off").toEqual([]);
  });

  it("the refresh counts a refused write and does not throw", async () => {
    use({ fail: ["upsert match_scores"], tables: boardTables() });
    await expect(runMatchScoreRefreshJob()).resolves.toMatchObject({ failed: 1, postingsScored: 0 });
    expect(console.error).toHaveBeenCalled();
  });
});
