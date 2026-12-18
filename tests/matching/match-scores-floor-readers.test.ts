/**
 * MATCH-SCORES-FLOOR-1, plan (b) items 3, 5 and 8: ONE shared floor, and no reader that acts on a score below it.
 *
 * `match_scores` no longer stores a score under `MATCH_SCORE_FLOOR` (60) for an unprotected pair, so every reader that filters on a minimum score must
 * be at or above the floor, or it would be reading rows that no longer exist. This file is the standing check: it fails when a reader threshold is
 * lowered under the floor, when the floor stops being the single source of truth, or when removing the sub-floor rows would change what a reader returns.
 *
 * No database: constants, pure selectors and the migration text.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MATCH_SCORE_FLOOR, getDisplayMatchTier, getMatchTier } from "@/lib/match-tier";
import { PROMOTED_MIN_SCORE } from "@/lib/ads/promoted";
import { AUTO_APPLY_MIN_SCORE } from "@/lib/auto-apply/config";
import { MIN_DIGEST_SCORE, selectDigestJobs, type DigestCandidate } from "@/lib/digest/select";
import { MATCH_COVERAGE_VERSION, MATCH_SCORING_FORMULA_VERSION } from "@/lib/matching/coverage-version";
import { isMarkerCurrent } from "@/lib/matching/refresh-users";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("the shared floor (plan (b)(8))", () => {
  it("is 60: the bottom of the tier system, the lowest score any reader acts on", () => {
    expect(MATCH_SCORE_FLOOR).toBe(60);
  });

  it("getDisplayMatchTier draws its line at the floor: a tier at the floor, none one point under it", () => {
    expect(getDisplayMatchTier(MATCH_SCORE_FLOOR - 1)).toBeNull();
    expect(getDisplayMatchTier(MATCH_SCORE_FLOOR)).toBe(getMatchTier(MATCH_SCORE_FLOOR));
  });

  it("PROMOTED_MIN_SCORE IS the floor, not a second copy of 60", () => {
    expect(PROMOTED_MIN_SCORE).toBe(MATCH_SCORE_FLOOR);
    expect(read("src/lib/ads/promoted.ts")).toMatch(/PROMOTED_MIN_SCORE\s*=\s*MATCH_SCORE_FLOOR\s*;/);
  });

  it("no reader threshold is under the floor: promoted ads (60), the digest (70), win-back (70, the digest's own), Auto-Apply (80)", () => {
    expect(PROMOTED_MIN_SCORE).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
    expect(MIN_DIGEST_SCORE).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
    expect(AUTO_APPLY_MIN_SCORE).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
    // Win-back has no constant of its own: it reuses the digest's, so it cannot drift below the floor without the digest doing so too.
    const winBack = read("src/lib/notifications/win-back/send.ts");
    expect(winBack).toMatch(/\.gte\("score",\s*MIN_DIGEST_SCORE\)/);
    expect(winBack).not.toMatch(/\.gte\("score",\s*\d+\)/);
  });

  it("the SQL minimum score on the promoted-ads function is not under the floor (the newest definition of p_min_score's default wins)", () => {
    const dir = join(ROOT, "supabase", "migrations");
    let last: number | null = null;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith(".sql")) continue;
      const m = [...readFileSync(join(dir, f), "utf8").matchAll(/p_min_score\s+integer\s+default\s+(\d+)/gi)];
      if (m.length > 0) last = Number(m[m.length - 1][1]);
    }
    expect(last, "found no `p_min_score integer default N` in any migration: the check is blind").not.toBeNull();
    expect(last!).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
  });

  it("no src file spells a stored-score minimum as a bare number under the floor (a `.gte(\"score\", N)` with N < 60)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) {
          const text = readFileSync(p, "utf8");
          for (const m of text.matchAll(/\.(?:gte|gt)\(\s*["'](?:score|match_score)["']\s*,\s*(\d+)\s*\)/g)) {
            if (Number(m[1]) < MATCH_SCORE_FLOOR) offenders.push(`${p.slice(ROOT.length + 1)}: ${m[0]}`);
          }
        }
      }
    };
    walk(join(ROOT, "src"));
    expect(offenders).toEqual([]);
  });
});

describe("the readers return the same rows with or without the sub-floor rows (plan (b)(3))", () => {
  // The same pool of scores, once as the old cache held it (everything) and once as the new cache holds it (nothing under the floor).
  const ALL = [3, 12, 41, 59, 60, 64, 69, 70, 75, 79, 80, 88, 95];
  const STORED = ALL.filter((s) => s >= MATCH_SCORE_FLOOR);

  for (const [name, min] of [
    ["promoted ads", PROMOTED_MIN_SCORE],
    ["the digest and win-back", MIN_DIGEST_SCORE],
    ["Auto-Apply's queue gate", AUTO_APPLY_MIN_SCORE],
  ] as const) {
    it(`${name} (>= ${min}) select the identical scores from either cache`, () => {
      expect(STORED.filter((s) => s >= min)).toEqual(ALL.filter((s) => s >= min));
    });
  }

  it("selectDigestJobs returns the identical jobs from either cache", () => {
    const candidate = (jobId: string, score: number): DigestCandidate => ({
      jobId,
      title: `Role ${jobId}`,
      companyName: "Co",
      location: null,
      score,
      postedAt: "2026-12-01T00:00:00Z",
      alreadyActedOn: false,
      explanation: { matchedSkills: ["a", "b", "c"], missingSkills: [], seniorityAlignment: "match" },
    });
    const full = ALL.map((s, i) => candidate(`j${i}`, s));
    const stored = full.filter((c) => c.score >= MATCH_SCORE_FLOOR);
    expect(selectDigestJobs(stored)).toEqual(selectDigestJobs(full));
    expect(selectDigestJobs(full).length).toBeGreaterThan(0);
  });
});

describe("the scoring version the marker is checked against (plan (b)(7), the version-constant reset)", () => {
  const ctx = { resumeId: "r1", resumeStamp: "2026-12-01T00:00:00.000Z" };
  const marker = (v: number) => ({ scoredThrough: "2026-12-10T00:00:00.000Z", resumeId: "r1", resumeStamp: "2026-12-01T00:00:00.000Z", scoringVersion: v });

  it("folds the floor in, so changing the floor resets every user's marker on its own", () => {
    expect(MATCH_COVERAGE_VERSION).toBe(MATCH_SCORING_FORMULA_VERSION * 1000 + MATCH_SCORE_FLOOR);
    expect(MATCH_COVERAGE_VERSION).not.toBe(MATCH_SCORING_FORMULA_VERSION * 1000 + (MATCH_SCORE_FLOOR - 10));
  });

  it("a marker written under another version is not current; one written under this version is", () => {
    expect(isMarkerCurrent(marker(MATCH_COVERAGE_VERSION), ctx, MATCH_COVERAGE_VERSION)).toBe(true);
    expect(isMarkerCurrent(marker(MATCH_COVERAGE_VERSION - 1), ctx, MATCH_COVERAGE_VERSION)).toBe(false);
    expect(isMarkerCurrent(marker(MATCH_COVERAGE_VERSION + 1), ctx, MATCH_COVERAGE_VERSION)).toBe(false);
  });

  it("a marker for another base resume, or for the same resume at other content, is not current", () => {
    expect(isMarkerCurrent(marker(MATCH_COVERAGE_VERSION), { ...ctx, resumeId: "r2" }, MATCH_COVERAGE_VERSION)).toBe(false);
    expect(isMarkerCurrent(marker(MATCH_COVERAGE_VERSION), { ...ctx, resumeStamp: "2026-12-02T00:00:00.000Z" }, MATCH_COVERAGE_VERSION)).toBe(false);
  });

  it("no marker at all is not current", () => {
    expect(isMarkerCurrent(null, ctx, MATCH_COVERAGE_VERSION)).toBe(false);
  });
});
