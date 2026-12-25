/**
 * What the two public surfaces ask the database, request by request (PUBLIC-JOBS-CACHE): the signed-out /jobs page and the job page's "explore more" links.
 * The page and helper are the real ones; the cache is Next's own (tests/seo/support/next-cache-harness.ts) and the database is a counted `fetch`.
 */
import { asRequest, atSecond, db, installClock, installDatabase, ANON_KEY } from "./support/next-cache-harness";
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/require-user")>()),
  getOptionalUser: vi.fn(async () => null),
}));
/* The request-scoped client, for whatever still uses it: the same anon client, so its queries are counted too. */
vi.mock("@/lib/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/server")>()),
  createClient: vi.fn(async () => (await import("@/lib/supabase/public-read")).createPublicReadClient()),
}));

import JobsPage from "@/app/(app)/jobs/(feed)/page";
import { JobsPublicLanding } from "@/components/jobs/public-landing";

type Props = { facets: Array<{ href: string; label: string; count: number }>; total: number; jobs: Array<{ title: string }> };

async function visit(): Promise<Props> {
  const tree = (await asRequest(() => JobsPage({ searchParams: Promise.resolve({}) }))) as unknown as { type: unknown; props: Props };
  expect(tree.type).toBe(JobsPublicLanding);
  return tree.props;
}

let errors: string[] = [];

beforeEach(() => {
  db.reset();
  installClock();
  installDatabase();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(" ")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("signed-out /jobs", () => {
  it("POSITIVE CONTROL: a first visit shows the categories, the total and the rows, from one query each", async () => {
    const page = await visit();
    expect(page.facets.map((f) => [f.href, f.count])).toEqual([["/jobs/remote", 12], ["/jobs/remote/nigeria", 6], ["/jobs/in/lagos", 9]]);
    expect([page.total, page.jobs.map((j) => j.title)]).toEqual([40, ["First listing"]]);
    expect([db.of("counts"), db.of("preview")]).toEqual([1, 1]);
  });

  it("a second visit within 10 minutes runs no query and shows the same thing", async () => {
    const first = await visit();
    db.total = 99;
    atSecond(599);
    const second = await visit();
    expect([db.of("counts"), db.of("preview")]).toEqual([1, 1]);
    expect(second).toEqual(first);
  });

  it("a visit after 10 minutes queries again and shows the NEW answer, not the old copy", async () => {
    await visit();
    db.total = 55;
    db.counts = { ...db.counts, remote_count: 30 };
    atSecond(601);
    const after = await visit();
    expect([after.total, after.facets[0].count]).toEqual([55, 30]);
    expect([db.of("counts"), db.of("preview")]).toEqual([2, 2]);
  });

  it("when the database fails just after the 10 minutes, the visitor gets today's fallback, not the old copy, and it is logged", async () => {
    await visit();
    db.failing = true;
    atSecond(601);
    const page = await visit();
    expect([page.facets, page.total, page.jobs]).toEqual([[], 0, []]);
    expect(errors.some((e) => e.startsWith("[jobs landing] could not load category counts:"))).toBe(true);
    expect(errors.some((e) => e.startsWith("[jobs landing] could not load open listings:"))).toBe(true);
  });

  it("an error is not cached: the very next visit queries again and recovers", async () => {
    db.failing = true;
    expect((await visit()).facets).toEqual([]);
    db.failing = false;
    const page = await visit();
    expect([page.total, page.facets.length]).toEqual([40, 3]);
    expect([db.of("counts"), db.of("preview")]).toEqual([2, 2]);
  });

  it("reads with the anon key and no cookie, so nothing about a person can enter the shared cache", async () => {
    await visit();
    expect(db.queries.length).toBeGreaterThan(0);
    for (const q of db.queries) {
      expect(q.headers.get("apikey")).toBe(ANON_KEY);
      expect(q.headers.get("authorization")).toBe(`Bearer ${ANON_KEY}`);
      expect(q.headers.get("cookie")).toBeNull();
    }
  });
});

describe("the job page's explore-more links", () => {
  const source = readFileSync("src/app/(app)/jobs/[id]/page.tsx", "utf8");

  it("the page reads them through the shared cache", () => {
    expect(source).toContain("relevantJobLandingLinks(cachedJobLandingLinks, job)");
  });

  it("a job that can get no link (not remote, no tracked city) runs no counts query at all", async () => {
    const { relevantJobLandingLinks } = await import("@/lib/seo/landing-page-links");
    const { createPublicReadClient } = await import("@/lib/supabase/public-read");
    for (const job of [
      { work_type: "onsite", location: "Berlin, Germany", external_source: null },
      { work_type: "hybrid", location: "Accra, Ghana", external_source: null },
      { work_type: null, location: null, external_source: "greenhouse:acme" },
    ]) {
      await expect(relevantJobLandingLinks(createPublicReadClient(), job as never)).resolves.toEqual([]);
    }
    expect(db.queries).toHaveLength(0);
  });

  it("the pages and files that stay live do not import the cache", () => {
    for (const file of [
      "src/app/(app)/jobs/remote/page.tsx",
      "src/app/(app)/jobs/remote/[country]/page.tsx",
      "src/app/(app)/jobs/in/[city]/page.tsx",
      "src/app/(app)/scholarships/fully-funded/page.tsx",
      "src/app/(app)/scholarships/degree/[level]/page.tsx",
      "src/app/sitemap.ts",
    ]) {
      expect(readFileSync(file, "utf8"), file).not.toContain("public-jobs-cache");
    }
  });
});
