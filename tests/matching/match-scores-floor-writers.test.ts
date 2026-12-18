/**
 * MATCH-SCORES-FLOOR-1, plan (b) items 1, 6 and 9 and the binding rules R1 and A1: what the two score writers do with a score under the floor.
 *
 *   R1  an UNPROTECTED pair under the floor has NO row, and an older row for it is deleted; a PROTECTED pair (an `applications` row or an
 *       `auto_apply_queue` row for that user and job) keeps its row, UPDATED to the current score even under the floor, never deleted.
 *   A1  the delete touches only pairs the writer has just re-scored, in bounded id lists, and there is no set-based "delete everything under the floor".
 *
 * Real database for the writers; a recording stub for the delete batching and the fail-safe, which need a shape no real table makes cheaply.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { deletePostingsCascade } from "../support/delete-orgs";
import { persistMatchScores, type ScoredJobLike } from "@/lib/matching/compute-and-store";
import { persistScoresOrRetryStale } from "@/lib/matching/refresh-job";
import { MAX_DELETE_IDS_PER_STATEMENT, deleteRescoredBelowFloor, splitByFloor } from "@/lib/matching/floor-persist";
import { MATCH_SCORE_FLOOR, getMatchTier } from "@/lib/match-tier";
import { AUTO_APPLY_DAILY_SUBMIT_CAP, AUTO_APPLY_FREE_PER_WEEK, AUTO_APPLY_MIN_SCORE } from "@/lib/auto-apply/config";
import { CREDIT_COSTS } from "@/lib/credits/costs";
import type { TablesInsert } from "@/lib/supabase/types";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
  if (!process.env[key]) throw new Error(`Match-score floor writer test cannot run: ${key} is not set.`);
}

const users: string[] = [];
const postings: string[] = [];

async function newUser(label: string) {
  const u = await createTestUser(`msfloor-${label}`);
  users.push(u.id);
  return u.id;
}

async function newPosting() {
  const row: TablesInsert<"job_postings"> = {
    source_type: "external",
    external_source: "msfloor-test",
    external_url: `https://example.test/${randomUUID()}`,
    title: "MSFLOOR Fixture Role",
    company_name: "MSFLOOR Fixture Co",
    description: "Fixture posting for the match-score floor suite.",
    structured_jd: { skills: ["sql", "python"] },
    status: "open",
    posted_at: new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
    dedup_fingerprint: randomUUID(),
  };
  const { data, error } = await admin.from("job_postings").insert(row).select("id").single();
  if (error) throw error;
  postings.push(data!.id);
  return data!.id as string;
}

const scored = (jobId: string, score: number): ScoredJobLike => ({
  job: { id: jobId },
  score,
  tier: getMatchTier(score),
  explanation: { matchedSkills: ["sql", "python", "aws"], missingSkills: ["go"], seniorityAlignment: "unknown" },
});

async function storedScore(userId: string, jobId: string): Promise<number | null> {
  const { data, error } = await admin.from("match_scores").select("score").eq("user_id", userId).eq("job_posting_id", jobId).maybeSingle();
  if (error) throw error;
  return data ? data.score : null;
}

async function protectByApplication(userId: string, jobId: string) {
  const { error } = await admin.from("applications").insert({ user_id: userId, job_posting_id: jobId });
  if (error) throw error;
}

async function protectByQueue(userId: string, jobId: string, score: number): Promise<string> {
  const { data, error } = await admin
    .from("auto_apply_queue")
    .insert({ user_id: userId, job_posting_id: jobId, match_score: score, tier: score >= 80 ? "excellent" : "good", source_type: "external", status: "pending" })
    .select("id")
    .single();
  if (error) throw error;
  return data!.id as string;
}

afterAll(async () => {
  await deletePostingsCascade(admin as never, postings);
  await deleteTestUsers(users);
}, 60_000);

describe("persistMatchScores (the feed and job-page writer): nothing under the floor for an unprotected pair (plan (b)(1))", () => {
  let userId: string;
  let high: string, atFloor: string, below: string;
  beforeAll(async () => {
    userId = await newUser("feed");
    [high, atFloor, below] = await Promise.all([newPosting(), newPosting(), newPosting()]);
    await persistMatchScores(userId, [scored(high, 85), scored(atFloor, MATCH_SCORE_FLOOR), scored(below, MATCH_SCORE_FLOOR - 1)]);
  }, 60_000);

  it("writes the score at 85 and the score AT the floor", async () => {
    expect(await storedScore(userId, high)).toBe(85);
    expect(await storedScore(userId, atFloor)).toBe(MATCH_SCORE_FLOOR);
  });

  it("writes NOTHING for the score one point under the floor", async () => {
    expect(await storedScore(userId, below)).toBeNull();
  });
});

describe("R1, plan (b)(6): a protected pair keeps a row, at its current score, even under the floor", () => {
  it("an application row protects the pair: a first score of 55 IS written", async () => {
    const userId = await newUser("app-first");
    const job = await newPosting();
    await protectByApplication(userId, job);
    await persistMatchScores(userId, [scored(job, 55)]);
    expect(await storedScore(userId, job)).toBe(55);
  }, 60_000);

  it("a queue row protects the pair: a first score of 55 IS written", async () => {
    const userId = await newUser("queue-first");
    const job = await newPosting();
    await protectByQueue(userId, job, 85);
    await persistMatchScores(userId, [scored(job, 55)]);
    expect(await storedScore(userId, job)).toBe(55);
  }, 60_000);

  it("an unprotected neighbour in the SAME batch is still dropped", async () => {
    const userId = await newUser("mixed");
    const [kept, dropped] = await Promise.all([newPosting(), newPosting()]);
    await protectByApplication(userId, kept);
    await persistMatchScores(userId, [scored(kept, 40), scored(dropped, 40)]);
    expect(await storedScore(userId, kept)).toBe(40);
    expect(await storedScore(userId, dropped)).toBeNull();
  }, 60_000);
});

describe("plan (b)(9), test 1 of 2: a PROTECTED pair scored 85 then 55 leaves a row at 55, and Auto-Apply's claim sees 55 and refuses", () => {
  it("row at 55, and the claim says below_threshold", async () => {
    const userId = await newUser("protected-drop");
    const job = await newPosting();
    await persistMatchScores(userId, [scored(job, 85)]);
    expect(await storedScore(userId, job)).toBe(85);

    const queueId = await protectByQueue(userId, job, 85);
    await persistMatchScores(userId, [scored(job, 55)]);
    expect(await storedScore(userId, job), "a protected pair must be UPDATED to the current score, not left at 85 and not deleted").toBe(55);

    const { data, error } = await admin.rpc("auto_apply_claim_submission", {
      p_user_id: userId,
      p_queue_id: queueId,
      p_min_score: AUTO_APPLY_MIN_SCORE,
      p_daily_cap: AUTO_APPLY_DAILY_SUBMIT_CAP,
      p_free_per_week: AUTO_APPLY_FREE_PER_WEEK,
      p_credit_cost: CREDIT_COSTS.autoApplySubmission,
    });
    expect(error).toBeNull();
    expect(data![0].ok).toBe(false);
    expect(data![0].reason).toBe("below_threshold");
  }, 60_000);
});

describe("plan (b)(9), test 2 of 2: an UNPROTECTED pair scored 85 then 55 leaves no row", () => {
  it("the old 85 is deleted, and nothing is written at 55", async () => {
    const userId = await newUser("unprotected-drop");
    const job = await newPosting();
    await persistMatchScores(userId, [scored(job, 85)]);
    expect(await storedScore(userId, job)).toBe(85);
    await persistMatchScores(userId, [scored(job, 55)]);
    expect(await storedScore(userId, job)).toBeNull();
  }, 60_000);

  it("the same through the refresh/rescore writer in its default overwrite mode", async () => {
    const userId = await newUser("unprotected-drop-overwrite");
    const job = await newPosting();
    await persistScoresOrRetryStale(admin, userId, [scored(job, 85)]);
    expect(await storedScore(userId, job)).toBe(85);
    const result = await persistScoresOrRetryStale(admin, userId, [scored(job, 55)]);
    expect(result.ok).toBe(true);
    expect(await storedScore(userId, job)).toBeNull();
  }, 60_000);
});

describe("persistScoresOrRetryStale in the refresh's insert-missing mode (plan (b)(1))", () => {
  it("writes nothing under the floor for an unprotected pair, and reports success with zero written", async () => {
    const userId = await newUser("refresh-low");
    const [low, high] = await Promise.all([newPosting(), newPosting()]);
    const result = await persistScoresOrRetryStale(admin, userId, [scored(low, 30), scored(high, 72)], "insert-missing");
    expect(result.ok).toBe(true);
    expect(result.persisted).toBe(1);
    expect(result.insertedIds).toEqual([high]);
    expect(await storedScore(userId, low)).toBeNull();
    expect(await storedScore(userId, high)).toBe(72);
  }, 60_000);

  it("a batch that is ALL under the floor is a success that wrote nothing, not a failure", async () => {
    const userId = await newUser("refresh-all-low");
    const job = await newPosting();
    const result = await persistScoresOrRetryStale(admin, userId, [scored(job, 10)], "insert-missing");
    expect(result).toEqual({ persisted: 0, ok: true, insertedIds: [] });
  }, 60_000);

  it("writes a protected pair at its score even under the floor", async () => {
    const userId = await newUser("refresh-protected");
    const job = await newPosting();
    await protectByApplication(userId, job);
    const result = await persistScoresOrRetryStale(admin, userId, [scored(job, 33)], "insert-missing");
    expect(result.persisted).toBe(1);
    expect(await storedScore(userId, job)).toBe(33);
  }, 60_000);

  it("never deletes or overwrites: an existing 85 stays when the same pair is offered at 55 (insert-missing only fills gaps)", async () => {
    const userId = await newUser("refresh-keeps");
    const job = await newPosting();
    await persistScoresOrRetryStale(admin, userId, [scored(job, 85)], "insert-missing");
    await persistScoresOrRetryStale(admin, userId, [scored(job, 55)], "insert-missing");
    expect(await storedScore(userId, job)).toBe(85);
  }, 60_000);
});

// ── A1: the delete is bounded, and it is never a set-based sweep ─────────────────────────────────────────────

type Call = { op: string; args: unknown[] };

/** A minimal PostgREST-shaped stub: records every statement and answers the three shapes floor-persist.ts uses. */
function stubClient(opts: { stored?: string[]; protectedIds?: string[]; failProtected?: boolean }) {
  const calls: Call[] = [];
  const deletedIdLists: string[][] = [];
  const stored = opts.stored ?? [];
  const select = (table: string) => {
    const state: { eqs: Record<string, unknown>; from: number; to: number } = { eqs: {}, from: 0, to: 0 };
    const builder: Record<string, unknown> = {};
    builder.eq = (c: string, v: unknown) => {
      state.eqs[c] = v;
      return builder;
    };
    builder.order = () => builder;
    builder.range = (from: number, to: number) => {
      calls.push({ op: `select ${table}`, args: [from, to] });
      if (table === "match_scores") return Promise.resolve({ data: stored.slice(from, to + 1).map((job_posting_id) => ({ job_posting_id })), error: null });
      if (opts.failProtected) return Promise.resolve({ data: null, error: { message: "simulated outage" } });
      const ids = table === "applications" ? opts.protectedIds ?? [] : [];
      return Promise.resolve({ data: ids.slice(from, to + 1).map((job_posting_id) => ({ job_posting_id })), error: null });
    };
    return builder;
  };
  const client = {
    from(table: string) {
      return {
        select: () => select(table),
        delete: () => {
          const b: Record<string, unknown> = {};
          b.eq = () => b;
          b.in = (_c: string, list: string[]) => {
            calls.push({ op: `delete ${table}`, args: [list.length] });
            deletedIdLists.push(list);
            return Promise.resolve({ error: null, count: list.length });
          };
          return b;
        },
      };
    },
  };
  return { client: client as never, calls, deletedIdLists };
}

describe("A1: the delete is for just-re-scored pairs, in bounded id lists", () => {
  it("1,203 re-scored pairs with stored rows are deleted in statements of at most 500 ids, and every id exactly once", async () => {
    const ids = Array.from({ length: 1203 }, (_, i) => `job-${i}`);
    const stub = stubClient({ stored: ids });
    const result = await deleteRescoredBelowFloor(stub.client, "u1", ids);
    expect(result).toEqual({ ok: true, deleted: 1203 });
    expect(stub.deletedIdLists.length).toBeGreaterThan(1);
    for (const l of stub.deletedIdLists) expect(l.length).toBeLessThanOrEqual(MAX_DELETE_IDS_PER_STATEMENT);
    expect(stub.deletedIdLists.flat().sort()).toEqual([...ids].sort());
  });

  it("only pairs that have a stored row are deleted: the user's other rows are never named", async () => {
    const stub = stubClient({ stored: ["a", "b", "c", "d"] });
    await deleteRescoredBelowFloor(stub.client, "u1", ["b", "d", "never-stored"]);
    expect(stub.deletedIdLists.flat().sort()).toEqual(["b", "d"]);
  });

  it("nothing re-scored under the floor means no delete statement at all", async () => {
    const stub = stubClient({ stored: ["a"] });
    expect(await deleteRescoredBelowFloor(stub.client, "u1", [])).toEqual({ ok: true, deleted: 0 });
    expect(stub.calls).toEqual([]);
  });

  it("no src file under src/lib/matching deletes from match_scores except by an explicit id list (no set-based sweep ships)", () => {
    const dir = join(__dirname, "..", "..", "src", "lib", "matching");
    const offenders: string[] = [];
    for (const f of ["floor-persist.ts", "compute-and-store.ts", "refresh-job.ts", "refresh-users.ts", "post-ingest-refresh.ts"]) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const m of text.matchAll(/from\("match_scores"\)[\s\S]{0,200}?\.delete\([^)]*\)([\s\S]{0,160})/g)) {
        if (!/\.in\(\s*"job_posting_id"/.test(m[1])) offenders.push(`${f}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("the protected set cannot be read: nothing is dropped (the safe direction)", () => {
  it("every score is kept as before this change, and no delete is issued", async () => {
    const stub = stubClient({ failProtected: true });
    const split = await splitByFloor(stub.client, "u1", [scored("a", 20), scored("b", 90)]);
    expect(split.drop).toEqual([]);
    expect(split.keep.map((s) => s.job.id)).toEqual(["a", "b"]);
  });

  it("when it CAN be read, only the protected under-floor pair survives alongside the at-floor ones", async () => {
    const stub = stubClient({ protectedIds: ["p"] });
    const split = await splitByFloor(stub.client, "u1", [scored("p", 20), scored("q", 20), scored("r", 60)]);
    expect(split.keep.map((s) => s.job.id)).toEqual(["p", "r"]);
    expect(split.drop.map((s) => s.job.id)).toEqual(["q"]);
  });

  it("a batch with nothing under the floor never reads the protected set at all", async () => {
    const stub = stubClient({});
    const split = await splitByFloor(stub.client, "u1", [scored("a", 60), scored("b", 99)]);
    expect(split.drop).toEqual([]);
    expect(stub.calls).toEqual([]);
  });
});
