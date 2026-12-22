/**
 * runMatchScoreRefreshJob (src/lib/matching/refresh-job.ts) — send-latency-2,
 * the background scoring-refresh job docs/jobs-feed-pagination.md's own
 * "Step 2" scoped and deferred. Runs for real against the live database,
 * same shape as tests/mentorship/session-reminders.test.ts and
 * no-show-sweep.test.ts — nothing here has an external side effect (no
 * email, no payment) to mock, so unlike those two there is nothing to mock
 * at all.
 *
 * BECAUSE THIS RUNS AGAINST THE SHARED HOSTED PROJECT, it processes every
 * real candidate user with a base resume, not just this file's fixtures —
 * that is the job's own real behaviour, not a test artefact. Every
 * assertion below is scoped to THIS FILE's own fixture ids (a specific
 * user × posting pair in match_scores), never to `summary`'s aggregate
 * counts (eligiblePostings/usersConsidered/etc.) — those legitimately
 * include ambient data from other sessions and would make this suite as
 * flaky as tests/seo/landing-page-links.test.ts's own ambient-count
 * assertions, which is exactly the failure class to avoid.
 *
 * TWO REAL SOURCES OF CROSS-SUITE CONTENTION HIT THIS FILE DURING
 * DEVELOPMENT — worth naming, because both broke `main`'s CI directly, not
 * just a local run, and both are now actually FIXED rather than
 * documented-and-tolerated:
 *
 *  1. The eligible-board query's `.limit()` had no `.order()` ahead of it —
 *     non-deterministic once real row count (this repo's own test suite
 *     creates open `job_postings` fixtures in 50+ files, all sharing one
 *     database within a single CI workflow job) passed the cap, so a
 *     just-inserted test posting could be silently excluded from the
 *     returned page. Fixed by ordering newest-first before the limit, and
 *     by raising the cap itself (see MAX_ELIGIBLE_POSTINGS's own comment)
 *     — CI-wide fixture noise needed real headroom, not just determinism.
 *  2. A posting deleted mid-run (by another suite's own cleanup) failed a
 *     user's WHOLE match_scores batch on one stale foreign-key reference —
 *     see refresh-job.ts's own header for the real fix
 *     (`persistScoresOrRetryStale`), which retries with the stale
 *     reference filtered out instead of losing an otherwise-valid batch.
 *
 * Both are this repo's own documented class of shared-DB contention
 * (CLAUDE.md: "expect other concurrent sessions' fixtures... in it"), and
 * — corrected from an earlier version of this comment — NEITHER is
 * CI-exempt: CI gives each WORKFLOW JOB its own ephemeral database, but
 * every test FILE within that one job still shares that single database in
 * parallel with every other file. A future addition to this file should
 * assume CI-wide contention is real, not assume the ephemeral database
 * makes it moot.
 *
 * A THIRD CI FAILURE (2026-09-21, send-444/PR #531's own CI run — this
 * file's own diff was untouched, and #531's actual changes never go near
 * job_postings/match_scores) — deliberately NOT filed alongside the two
 * above, because unlike those it is NOT understood, and folding it into
 * "two real sources, both fixed" would overclaim. What's known:
 *   - `expect(verified, "an open, verified-org, listed posting must be
 *     scored").not.toBeNull()` failed — the exact assertion #1/#2 above
 *     were about — on an otherwise-unmodified rerun of the identical
 *     commit; the rerun passed clean with no code change, so it is real
 *     and reproducible-on-CI but not reproducible on demand.
 *   - It is NOT #1's bug recurring: MAX_ELIGIBLE_POSTINGS is 20,000, and
 *     no realistic CI-wide fixture count from this suite gets within
 *     orders of magnitude of that cap, so `.limit()` excluding this
 *     fixture's posting is not a plausible mechanism here.
 *   - It is NOT a Groq/LLM rate-limit flake (CLAUDE.md's own documented
 *     TPM/TPD incidents): `computeMatchScore` (src/lib/matching/score.ts)
 *     is confirmed algorithmic, synchronous, and makes no LLM or network
 *     call at all, so a provider-side rate limit cannot be the cause.
 *   - The actual mechanism is undetermined. Whoever picks this up next
 *     should not assume it is #1 or #2's class just because the symptom
 *     (a real, own-fixture posting scored null when it shouldn't be)
 *     looks similar — that similarity was checked and ruled out above,
 *     not assumed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  runMatchScoreRefreshJob,
  filterScorablePostings,
  persistScoresOrRetryStale,
  type ScorableJobPosting,
} from "@/lib/matching/refresh-job";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { deleteTestOrgs } from "../support/cleanup";
import type { TablesInsert } from "@/lib/supabase/types";
import type { ScoredJobLike } from "@/lib/matching/compute-and-store";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
  if (!process.env[key]) throw new Error(`Match-score refresh job test cannot run: ${key} is not set.`);
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

const createdUsers: string[] = [];
const createdOrgs: string[] = [];
const createdPostings: string[] = [];
const createdResumeIds: string[] = [];

afterAll(async () => {
  if (createdPostings.length) {
    const { error } = await admin.from("job_postings").delete().in("id", createdPostings);
    if (error) console.warn(`[cleanup] could not delete fixture postings: ${error.message}`);
  }
  if (createdResumeIds.length) {
    const { error } = await admin.from("resumes").delete().in("id", createdResumeIds);
    if (error) console.warn(`[cleanup] could not delete fixture resumes: ${error.message}`);
  }
  await deleteTestOrgs(createdOrgs);
  await deleteTestUsers(createdUsers);
}, 60_000);

async function insertOrg(verified: boolean) {
  const owner = await createTestUser(`msrls-org-owner-${verified ? "v" : "u"}`);
  createdUsers.push(owner.id);
  const { data, error } = await admin
    .from("organizations")
    .insert({
      name: `MSRLS ${verified ? "Verified" : "Unverified"} Org ${randomUUID().slice(0, 8)}`,
      created_by: owner.id,
      verified,
    })
    .select("id")
    .single();
  if (error) throw error;
  createdOrgs.push(data!.id as string);
  return data!.id as string;
}

async function insertPosting(
  overrides: Partial<TablesInsert<"job_postings">> & Pick<TablesInsert<"job_postings">, "source_type">,
) {
  const { data, error } = await admin
    .from("job_postings")
    .insert({
      title: "MSRLS Fixture Role",
      company_name: "MSRLS Fixture Co",
      description: "Fixture posting for the match-score refresh job suite.",
      structured_jd: { skills: ["sql", "python"] },
      status: "open",
      posted_at: new Date().toISOString(),
      last_checked_at: new Date().toISOString(),
      dedup_fingerprint: randomUUID(),
      ...overrides,
    })
    .select("id")
    .single();
  if (error) throw error;
  createdPostings.push(data!.id as string);
  return data!.id as string;
}

async function insertBaseResume(userId: string, skills: string[] = ["sql", "python"]) {
  const { data, error } = await admin
    .from("resumes")
    .insert({
      user_id: userId,
      is_base: true,
      structured_content: {
        contact: { name: "MSRLS Fixture Seeker" },
        summary: "Fixture resume for the match-score refresh job suite.",
        experience: [],
        education: [],
        skills,
      },
    })
    .select("id")
    .single();
  if (error) throw error;
  createdResumeIds.push(data!.id as string);
}

async function matchScoreFor(userId: string, jobPostingId: string) {
  const { data } = await admin
    .from("match_scores")
    .select("score, computed_at")
    .eq("user_id", userId)
    .eq("job_posting_id", jobPostingId)
    .maybeSingle();
  return data;
}

describe("filterScorablePostings — the pure org-verification gate, no database involved", () => {
  const posting = (overrides: Partial<ScorableJobPosting>): ScorableJobPosting => ({
    id: "posting-x",
    title: "Product Manager",
    structuredJd: { skills: [] },
    seniority: null,
    organizationId: null,
    ...overrides,
  });

  it("keeps a verified organisation's posting", () => {
    const result = filterScorablePostings([posting({ organizationId: "org-1" })], new Set(["org-1"]));
    expect(result).toHaveLength(1);
  });

  it("drops an unverified organisation's posting", () => {
    const result = filterScorablePostings([posting({ organizationId: "org-2" })], new Set(["org-1"]));
    expect(result).toHaveLength(0);
  });

  it("keeps an external posting (no organisation to verify)", () => {
    const result = filterScorablePostings([posting({ organizationId: null })], new Set());
    expect(result).toHaveLength(1);
  });
});

describe("persistScoresOrRetryStale — the FK-violation retry path itself, deterministically", () => {
  // Direct, deterministic coverage of the fix in refresh-job.ts's own "A
  // NARROW RACE, FOUND, THEN ACTUALLY FIXED NOT JUST DOCUMENTED" section:
  // three consecutive clean combined-suite runs were good evidence the fix
  // reduces real-world flakiness, but that's probabilistic evidence for an
  // intermittent failure, not a targeted proof of this function's own
  // branches. Each test below constructs the FK-violation condition
  // directly (a `job_posting_id` that was never inserted, standing in for
  // "deleted mid-run") rather than trying to reproduce real cross-suite
  // contention.
  let user: string;
  let posting: string;

  beforeAll(async () => {
    const seeker = await createTestUser("msrls-retry-seeker");
    user = seeker.id;
    createdUsers.push(user);
    // external, not internal — this test only needs a real job_postings row
    // to reference, not an organisation (internal postings require one via
    // the job_postings_internal_has_org check constraint).
    posting = await insertPosting({ source_type: "external", external_source: "msrls-retry-test", external_url: `https://example.test/${randomUUID()}` });
  }, 30_000);

  function scoredRow(jobPostingId: string): ScoredJobLike {
    return {
      job: { id: jobPostingId },
      // At or above the floor (MATCH_SCORE_FLOOR, 60) on purpose: these tests are about the foreign-key retry mechanics, and a score under the
      // floor is deliberately not written for an unprotected pair (tests/matching/match-scores-floor-writers.test.ts covers that rule).
      score: 62,
      tier: "fair",
      explanation: { matchedSkills: ["sql"], missingSkills: [], seniorityAlignment: "unknown" },
    };
  }

  it("persists normally when every posting in the batch is real — no FK violation to recover from", async () => {
    const result = await persistScoresOrRetryStale(admin, user, [scoredRow(posting)]);
    expect(result).toEqual({ persisted: 1, ok: true });

    const row = await matchScoreFor(user, posting);
    expect(row?.score).toBe(62);
  });

  it("retries with survivors and reports the partial count when one posting in the batch no longer exists", async () => {
    const deletedPostingId = randomUUID();
    const otherSeeker = await createTestUser("msrls-retry-seeker-partial");
    createdUsers.push(otherSeeker.id);

    const result = await persistScoresOrRetryStale(admin, otherSeeker.id, [
      scoredRow(posting),
      scoredRow(deletedPostingId),
    ]);

    expect(result, "the survivor must persist even though one row in the batch pointed at a stale posting").toEqual({
      persisted: 1,
      ok: true,
    });

    const survivorRow = await matchScoreFor(otherSeeker.id, posting);
    expect(survivorRow?.score).toBe(62);
    const staleRow = await matchScoreFor(otherSeeker.id, deletedPostingId);
    expect(staleRow, "the stale posting must never end up with a row — it doesn't exist to reference").toBeNull();
  });

  it("reports failure, not a false success, when every posting in the batch is stale", async () => {
    const allStaleSeeker = await createTestUser("msrls-retry-seeker-all-stale");
    createdUsers.push(allStaleSeeker.id);

    const result = await persistScoresOrRetryStale(admin, allStaleSeeker.id, [
      scoredRow(randomUUID()),
      scoredRow(randomUUID()),
    ]);

    expect(
      result,
      "summary.failed must actually increment here — a caller trusting {ok:true} with persisted:0 would silently under-count a real failure",
    ).toEqual({ persisted: 0, ok: false });
  });

  it("insert-missing (what the refresh uses): a row another writer already inserted is KEPT, and only the rows this call inserted are counted", async () => {
    const writerSeeker = await createTestUser("msrls-insert-missing-seeker");
    createdUsers.push(writerSeeker.id);
    const second = await insertPosting({ source_type: "external", external_source: "msrls-retry-test", external_url: `https://example.test/${randomUUID()}` });
    // another writer got there first, with a distinguishable score
    const { error } = await admin.from("match_scores").insert({
      user_id: writerSeeker.id,
      job_posting_id: posting,
      score: 1,
      tier: "fair",
      explanation: { matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" },
    });
    if (error) throw error;

    const result = await persistScoresOrRetryStale(admin, writerSeeker.id, [scoredRow(posting), scoredRow(second)], "insert-missing");

    expect(result.ok).toBe(true);
    expect(result.persisted, "only the pair that had no row was inserted, so only it is counted").toBe(1);
    expect(result.insertedIds).toEqual([second]);
    expect((await matchScoreFor(writerSeeker.id, posting))?.score, "the row the other writer inserted must not be overwritten").toBe(1);
    expect((await matchScoreFor(writerSeeker.id, second))?.score).toBe(62);
  });

  it("insert-missing keeps the FK-violation recovery: the survivors are inserted and counted, the stale posting never gets a row", async () => {
    const recoverSeeker = await createTestUser("msrls-insert-missing-recover");
    createdUsers.push(recoverSeeker.id);
    const result = await persistScoresOrRetryStale(admin, recoverSeeker.id, [scoredRow(posting), scoredRow(randomUUID())], "insert-missing");
    expect(result.ok).toBe(true);
    expect(result.persisted).toBe(1);
    expect(result.insertedIds).toEqual([posting]);
  });

  it("the default mode is still the overwrite upsert (the rescore relies on it)", async () => {
    const overwriteSeeker = await createTestUser("msrls-overwrite-seeker");
    createdUsers.push(overwriteSeeker.id);
    await admin.from("match_scores").insert({
      user_id: overwriteSeeker.id,
      job_posting_id: posting,
      score: 1,
      tier: "fair",
      explanation: { matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" },
    });
    const result = await persistScoresOrRetryStale(admin, overwriteSeeker.id, [scoredRow(posting)]);
    expect(result).toEqual({ persisted: 1, ok: true });
    expect((await matchScoreFor(overwriteSeeker.id, posting))?.score).toBe(62);
  });
});

describe("runMatchScoreRefreshJob — real gap-filling against the live database", () => {
  let seekerId: string;
  let verifiedOrgId: string;
  let unverifiedOrgId: string;

  let postingVerified: string;
  let postingUnverified: string;
  let postingUnlisted: string;
  let postingUnlistedApproved: string;
  let postingExternal: string;
  let postingStale: string;
  let postingClosed: string;

  beforeAll(async () => {
    const seeker = await createTestUser("msrls-seeker");
    seekerId = seeker.id;
    createdUsers.push(seekerId);
    await insertBaseResume(seekerId);

    [verifiedOrgId, unverifiedOrgId] = await Promise.all([insertOrg(true), insertOrg(false)]);

    [postingVerified, postingUnverified, postingUnlisted, postingUnlistedApproved, postingExternal, postingStale, postingClosed] =
      await Promise.all([
        insertPosting({ source_type: "internal", organization_id: verifiedOrgId }),
        insertPosting({ source_type: "internal", organization_id: unverifiedOrgId }),
        insertPosting({ source_type: "internal", organization_id: verifiedOrgId, unlisted_at: new Date().toISOString() }),
        insertPosting({
          source_type: "internal",
          organization_id: verifiedOrgId,
          unlisted_at: new Date().toISOString(),
          admin_review_decision: "approved",
        }),
        insertPosting({ source_type: "external", external_source: "msrls-test", external_url: `https://example.test/${randomUUID()}` }),
        insertPosting({ source_type: "internal", organization_id: verifiedOrgId, posted_at: daysAgo(45) }),
        insertPosting({ source_type: "internal", organization_id: verifiedOrgId, status: "closed" }),
      ]);
  }, 60_000);

  it("fills exactly the gaps a real seeker should have, and no others", async () => {
    const summary = await runMatchScoreRefreshJob();
    expect(summary.ok).toBe(true);

    const [verified, unverified, unlisted, unlistedApproved, external, stale, closed] = await Promise.all([
      matchScoreFor(seekerId, postingVerified),
      matchScoreFor(seekerId, postingUnverified),
      matchScoreFor(seekerId, postingUnlisted),
      matchScoreFor(seekerId, postingUnlistedApproved),
      matchScoreFor(seekerId, postingExternal),
      matchScoreFor(seekerId, postingStale),
      matchScoreFor(seekerId, postingClosed),
    ]);

    expect(verified, "an open, verified-org, listed posting must be scored").not.toBeNull();
    expect(
      unverified,
      "MONEY/PRIVACY BUG: an unverified organisation's posting was scored — the service-role read bypasses RLS and must re-check verification by hand",
    ).toBeNull();
    expect(unlisted, "an unlisted posting with no admin approval must not be scored").toBeNull();
    expect(
      unlistedApproved,
      "an unlisted posting the admin queue approved for the public feed must still be scored, same as it's still shown there",
    ).not.toBeNull();
    expect(external, "an external posting must be scored — nothing to verify").not.toBeNull();
    expect(stale, "a posting older than the 30-day freshness floor must not be scored").toBeNull();
    expect(closed, "a closed posting must not be scored").toBeNull();
  }, 60_000);

  it("is a no-op the second time for a user already fully covered — no rewrite, no new rows", async () => {
    const before = await matchScoreFor(seekerId, postingVerified);
    expect(before).not.toBeNull();

    const summary = await runMatchScoreRefreshJob();
    expect(summary.ok).toBe(true);

    const after = await matchScoreFor(seekerId, postingVerified);
    // Untouched, not just "still present": if the job re-scored a pair it
    // already had, computed_at would move forward on every run forever,
    // which is exactly the "re-score everything, every time" behaviour this
    // job's own header says it deliberately does NOT do.
    expect(after?.computed_at).toBe(before?.computed_at);
    expect(after?.score).toBe(before?.score);

    // Still nothing for the postings that should never be scored for this
    // seeker, on a second run either.
    const [unverified, unlisted, stale, closed] = await Promise.all([
      matchScoreFor(seekerId, postingUnverified),
      matchScoreFor(seekerId, postingUnlisted),
      matchScoreFor(seekerId, postingStale),
      matchScoreFor(seekerId, postingClosed),
    ]);
    expect(unverified).toBeNull();
    expect(unlisted).toBeNull();
    expect(stale).toBeNull();
    expect(closed).toBeNull();
  }, 60_000);

  it("fills ONLY the gap for a user with partial existing coverage — an existing row survives untouched", async () => {
    const partialSeeker = await createTestUser("msrls-partial-seeker");
    createdUsers.push(partialSeeker.id);
    await insertBaseResume(partialSeeker.id);

    // Pre-existing, deliberately IMPLAUSIBLE score for this seeker's real
    // resume/posting pair (a real recompute would score a skills-matching
    // fixture far higher) — the `computed_at` equality check below is the
    // real proof either way, this just makes a diff obvious at a glance.
    const { error: seedError } = await admin.from("match_scores").insert({
      user_id: partialSeeker.id,
      job_posting_id: postingVerified,
      score: 1,
      tier: "fair",
      explanation: { matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" },
      computed_at: new Date(Date.now() - 3600_000).toISOString(),
    });
    if (seedError) throw seedError;

    // Read back Postgres's OWN canonical string (it round-trips as
    // `+00:00`, not the `Z` suffix `toISOString()` produces) rather than
    // comparing against the JS string that was sent — otherwise this
    // assertion would fail on a harmless formatting difference and prove
    // nothing about whether the row was actually touched.
    const preExisting = await matchScoreFor(partialSeeker.id, postingVerified);

    const summary = await runMatchScoreRefreshJob();
    expect(summary.ok).toBe(true);

    const untouched = await matchScoreFor(partialSeeker.id, postingVerified);
    expect(untouched?.score, "an EXISTING match_scores row must never be overwritten by the gap-filler").toBe(1);
    expect(untouched?.computed_at).toBe(preExisting?.computed_at);

    // The external posting had no row at all for this user — that gap must
    // still be filled even though this user already had ONE score on file.
    const filled = await matchScoreFor(partialSeeker.id, postingExternal);
    expect(filled, "a genuinely missing pair must still be filled even for a partially-covered user").not.toBeNull();
  }, 60_000);

  it("THE 3 OCT MECHANISM: a posting whose seniority changes loses its scores through trigger 0069, and the next refresh restores exactly that posting", async () => {
    // What ingest does when a re-ingest derives a different `seniority` (or `structured_jd`) for an existing posting: the trigger deletes every
    // user's scores for it, and until a refresh runs every reader of stored scores sees it as unscored. The refresh now runs at the end of the
    // ingest route; this proves the job itself puts it back, and only it.
    const changing = await insertPosting({ source_type: "external", external_source: "msrls-test", external_url: `https://example.test/${randomUUID()}` });
    const bystander = await insertPosting({ source_type: "external", external_source: "msrls-test", external_url: `https://example.test/${randomUUID()}` });
    const first = await runMatchScoreRefreshJob();
    expect(first.ok).toBe(true);
    expect(first.complete).toBe(true);
    expect(await matchScoreFor(seekerId, changing)).not.toBeNull();
    const bystanderBefore = await matchScoreFor(seekerId, bystander);
    expect(bystanderBefore).not.toBeNull();

    const { error } = await admin.from("job_postings").update({ seniority: "senior" }).eq("id", changing);
    if (error) throw error;
    expect(await matchScoreFor(seekerId, changing), "trigger 0069 must have deleted the invalidated posting's score").toBeNull();
    expect((await matchScoreFor(seekerId, bystander))?.computed_at, "an unrelated posting's score is untouched").toBe(bystanderBefore?.computed_at);

    const restored = await runMatchScoreRefreshJob();
    expect(restored.ok).toBe(true);
    expect(restored.complete).toBe(true);
    expect(restored.stoppedBy).toBeNull();
    expect(await matchScoreFor(seekerId, changing), "the refresh must put the invalidated posting's score back").not.toBeNull();
    expect((await matchScoreFor(seekerId, bystander))?.computed_at, "and must not rewrite anything that was not missing").toBe(bystanderBefore?.computed_at);
  }, 60_000);

  it("a deadline that has already passed stops the job before it starts a user: complete is false, stoppedBy is deadline, and nothing is written", async () => {
    const lateSeeker = await createTestUser("msrls-deadline-seeker");
    createdUsers.push(lateSeeker.id);
    await insertBaseResume(lateSeeker.id);
    const summary = await runMatchScoreRefreshJob({ shouldStop: () => true });
    expect(summary.complete).toBe(false);
    expect(summary.stoppedBy).toBe("deadline");
    expect(summary.postingsScored).toBe(0);
    const { count } = await admin.from("match_scores").select("id", { count: "exact", head: true }).eq("user_id", lateSeeker.id);
    expect(count, "no half-written user").toBe(0);
    const rerun = await runMatchScoreRefreshJob();
    expect(rerun.complete, "a re-run finishes what the deadline cut off").toBe(true);
    expect((await admin.from("match_scores").select("id", { count: "exact", head: true }).eq("user_id", lateSeeker.id)).count).toBeGreaterThan(0);
  }, 60_000);

  it("TWO REFRESH RUNS AT THE SAME TIME (an ingest run's refresh overlapping the daily one): both finish without a failure and every pair has exactly one row, nothing overwritten", async () => {
    const racer = await createTestUser("msrls-concurrent-seeker");
    createdUsers.push(racer.id);
    await insertBaseResume(racer.id);
    const [a, b] = await Promise.all([runMatchScoreRefreshJob(), runMatchScoreRefreshJob()]);
    expect(a.ok && b.ok).toBe(true);
    expect(a.failed + b.failed, "an insert-if-absent writer never fails on a conflict").toBe(0);
    expect(a.complete && b.complete).toBe(true);
    const { data } = await admin.from("match_scores").select("job_posting_id").eq("user_id", racer.id);
    const ids = (data ?? []).map((r) => r.job_posting_id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size, "one row per posting").toBe(ids.length);
    // and a third run, once both are done, has nothing left to write for this user
    const before = await admin.from("match_scores").select("computed_at").eq("user_id", racer.id).order("job_posting_id");
    await runMatchScoreRefreshJob();
    const after = await admin.from("match_scores").select("computed_at").eq("user_id", racer.id).order("job_posting_id");
    expect(after.data, "the later 16:00-style run rewrites nothing the earlier runs already filled").toEqual(before.data);
  }, 90_000);
});
