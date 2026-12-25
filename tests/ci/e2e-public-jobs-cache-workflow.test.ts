/**
 * PUBLIC-JOBS-CACHE: signed-out /jobs is held for 10 minutes, so e2e/jobs-tracker-public-landing-data.spec.ts, which inserts postings and expects to see them,
 * passed only if nothing had loaded the page just before. The e2e job's server shortens the cache to 1 second; nothing else may set it, so that no other
 * build or server tests a different cache from production's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { steps?: Step[] };
const jobs = (parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> }).jobs;
const start = jobs["e2e-shard"]?.steps?.find((s) => s.name === "Start app");

describe("the e2e job's server", () => {
  it("POSITIVE CONTROL: the step that starts it exists", () => {
    expect(start?.run).toBe("npm run start &");
  });

  it("holds the public jobs reads for 1 second", () => {
    expect(start?.env?.PUBLIC_JOBS_CACHE_SECONDS).toBe("1");
  });

  it("is the only place any workflow sets it", () => {
    const mentions = readdirSync(".github/workflows").flatMap((file) =>
      readFileSync(`.github/workflows/${file}`, "utf8")
        .split("\n")
        .filter((line) => /^\s*PUBLIC_JOBS_CACHE_SECONDS\s*[:=]|PUBLIC_JOBS_CACHE_SECONDS=/.test(line))
        .map(() => file),
    );
    expect(mentions).toEqual(["ci.yml"]);
  });
});
