/**
 * src/lib/seo/public-jobs-cache.ts — the two anonymous reads held for 10 minutes and shared across requests. Next's own `unstable_cache` behind them
 * (tests/seo/support/next-cache-harness.ts), the database a counted `fetch`.
 */
import { asRequest, atSecond, counts, db, installClock, installDatabase, previewRow } from "./support/next-cache-harness";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cachedJobLandingLinks, cachedOpenJobsPreview, publicJobsCacheSeconds, PUBLIC_JOBS_CACHE_SECONDS } from "@/lib/seo/public-jobs-cache";
import { liveJobLandingLinks, relevantJobLandingLinks } from "@/lib/seo/landing-page-links";
import { loadOpenJobsPreview } from "@/lib/seo/landing-page-data";
import { createPublicReadClient } from "@/lib/supabase/public-read";

const links = () => asRequest(() => cachedJobLandingLinks());
const preview = (limit?: number) => asRequest(() => cachedOpenJobsPreview(limit));

beforeEach(() => {
  db.reset();
  installClock();
  installDatabase();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each([
  ["category counts", "counts" as const, links, () => { db.counts = counts({ remote_count: 30 }); }],
  ["open-jobs preview", "preview" as const, () => preview(), () => { db.total = 77; }],
])("%s", (_name, kind, read, change) => {
  it("is held for 10 minutes: no second query, and the same answer", async () => {
    expect(PUBLIC_JOBS_CACHE_SECONDS).toBe(600);
    const first = await read();
    change();
    atSecond(599);
    await expect(read()).resolves.toEqual(first);
    expect(db.of(kind)).toBe(1);
  });

  it("after 10 minutes runs exactly ONE query, returns the new answer, and holds that one", async () => {
    const first = await read();
    change();
    atSecond(601);
    const second = await read();
    expect(second).not.toEqual(first);
    expect(db.of(kind)).toBe(2);
    atSecond(700);
    await expect(read()).resolves.toEqual(second);
    expect(db.of(kind)).toBe(2);
  });

  it("an error is never cached: each call asks again until one succeeds", async () => {
    db.failing = true;
    await expect(read()).rejects.toThrow("canceling statement due to statement timeout");
    await expect(read()).rejects.toThrow("canceling statement due to statement timeout");
    expect(db.of(kind)).toBe(2);
    db.failing = false;
    await expect(read()).resolves.toBeDefined();
    await read();
    expect(db.of(kind)).toBe(3);
  });

  it("after 10 minutes, a failing database gives the caller the error (never the old copy), and the next call asks again", async () => {
    await read();
    db.failing = true;
    atSecond(601);
    await expect(read()).rejects.toThrow("canceling statement due to statement timeout");
    expect(db.of(kind)).toBe(2);
    db.failing = false;
    change();
    await read();
    expect(db.of(kind)).toBe(3);
  });

  it("hours later, the first visitor gets today's answer and not the one from hours ago", async () => {
    const old = await read();
    change();
    atSecond(6 * 60 * 60);
    await expect(read()).resolves.not.toEqual(old);
  });

  it("the moving 30-day floor is not part of the key: a later call has a new floor and still hits", async () => {
    await read();
    atSecond(300);
    await read();
    expect(db.of(kind)).toBe(1);
  });
});

describe("keys and contents", () => {
  it("the two reads do not share an entry", async () => {
    const a = await links();
    const b = await preview();
    expect(Array.isArray(a)).toBe(true);
    expect(b).toEqual({ total: 40, jobs: [previewRow("First listing")] });
  });

  it("different preview limits are different entries, each asked once", async () => {
    await preview(1);
    await preview(6);
    await preview(1);
    expect(db.queries.map((q) => new URL(q.url).searchParams.get("limit"))).toEqual(["1", "6"]);
  });

  it("the preview is what the live loader returns, from the same query", async () => {
    const live = await loadOpenJobsPreview(createPublicReadClient());
    const liveUrl = db.queries[0].url;
    await expect(preview()).resolves.toEqual(live);
    expect(db.queries[1].url).toBe(liveUrl);
  });

  it("the category links are what the live helper returns", async () => {
    db.counts = counts({ remote_count: 5, nigeria_count: 4, ghana_count: 5, abuja_count: 8, lagos_count: 0 });
    const live = await liveJobLandingLinks(createPublicReadClient());
    await expect(links()).resolves.toEqual(live);
  });
});

describe("one job's links, through the cache", () => {
  const all = counts({ remote_count: 9, nigeria_count: 9, ghana_count: 9, kenya_count: 9, south_africa_count: 9, lagos_count: 9, abuja_count: 9, nairobi_count: 9 });
  const linksFor = async (work_type: string | null, location: string | null) =>
    (await asRequest(() => relevantJobLandingLinks(cachedJobLandingLinks, { work_type, location, external_source: null } as never))).map((l) => l.href);

  it.each([
    ["remote", "Lagos, Nigeria", ["/jobs/remote", "/jobs/remote/nigeria", "/jobs/in/lagos"]],
    ["remote", "Berlin, Germany", ["/jobs/remote"]],
    ["remote", null, ["/jobs/remote"]],
    ["onsite", "Lagos, Nigeria", ["/jobs/in/lagos"]],
    ["hybrid", "Abuja", ["/jobs/in/abuja"]],
    [null, "Nairobi, Kenya", ["/jobs/in/nairobi"]],
    ["onsite", "Accra, Ghana", []],
    ["hybrid", null, []],
  ])("work type %s in %s", async (workType, location, expected) => {
    db.counts = all;
    await expect(linksFor(workType, location)).resolves.toEqual(expected);
    // The counts are asked for only when a link is possible.
    expect(db.of("counts")).toBe(expected.length === 0 ? 0 : 1);
  });

  it("two different jobs share the one cached answer", async () => {
    db.counts = all;
    await linksFor("remote", "Lagos");
    await linksFor("onsite", "Abuja");
    expect(db.of("counts")).toBe(1);
  });

  it("a failure is still no links and one log line, and the next job page asks again", async () => {
    db.failing = true;
    await expect(linksFor("remote", "Lagos, Nigeria")).resolves.toEqual([]);
    expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0]))).toEqual(["[seo] landing links unavailable: canceling statement due to statement timeout"]);
    db.failing = false;
    await expect(linksFor("remote", "Lagos, Nigeria")).resolves.toEqual(["/jobs/remote", "/jobs/remote/nigeria", "/jobs/in/lagos"]);
  });
});

describe("PUBLIC_JOBS_CACHE_SECONDS in the environment can only shorten the 10 minutes", () => {
  const setting = (value: string | undefined) => vi.stubEnv("PUBLIC_JOBS_CACHE_SECONDS", value as string);

  it.each([["1", 1], ["2", 2], ["599", 599], ["600", 600]])("a whole number from 1 to 600 is used: %s", (raw, seconds) => {
    setting(raw);
    expect(publicJobsCacheSeconds()).toBe(seconds);
  });

  it.each([undefined, "", "0", "601", "999", "1000", "86400", "-1", "1.5", "0.5", "1e2", "0x10", "01", " 1", "1 ", "1s", "abc", "Infinity", "NaN", "true"])("anything else means 600: %j", (raw) => {
    setting(raw);
    expect(publicJobsCacheSeconds()).toBe(600);
  });

  describe.each([
    ["category counts", "counts" as const, links, () => { db.counts = counts({ remote_count: 30 }); }],
    ["open-jobs preview", "preview" as const, () => preview(), () => { db.total = 77; }],
  ])("%s with 1", (_name, kind, read, change) => {
    it("the AGE LIMIT is 1 second: held just under it, the new answer just over it", async () => {
      setting("1");
      const first = await read();
      change();
      atSecond(0.9);
      await expect(read()).resolves.toEqual(first);
      atSecond(1.1);
      await expect(read()).resolves.not.toEqual(first);
      expect(db.of(kind)).toBe(2);
    });

    it("the REVALIDATE time is 1 second too: the refreshed entry is stored, so the next call inside a second runs no query", async () => {
      setting("1");
      await read();
      atSecond(2);
      await read();
      atSecond(2.5);
      await read();
      expect(db.of(kind)).toBe(2);
    });

    it("a longer setting cannot lengthen it: 3600 still queries after 10 minutes", async () => {
      setting("3600");
      await read();
      atSecond(599);
      await read();
      expect(db.of(kind)).toBe(1);
      atSecond(601);
      await read();
      expect(db.of(kind)).toBe(2);
    });
  });
});
