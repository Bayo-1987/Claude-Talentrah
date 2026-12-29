/**
 * SITEMAP-CAP: /sitemap.xml lists every listable job, not the first 1,000 the server happens to return, and never answers with no jobs.
 * The database is a fake that enforces a per-request row limit, as PostgREST does; the real filters are proved in sitemap-all-jobs-database.test.ts.
 */
import { resolveRouteData } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Job = {
  id: string; posted_at: string; source_type: "internal" | "external"; title: string; company_name: string; location: string | null; description: string;
};

const h = vi.hoisted(() => ({
  jobs: [] as unknown[],
  cap: 1000,
  failRead: false,
  failCount: false,
  jobReads: 0,
  cache: new Map<string, unknown>(),
  revalidate: [] as unknown[],
}));

/** `like` as Postgres reads it: `_` is one character (newline included), `%` any run of them. */
const likeToRegex = (pattern: string) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/_/g, "[\\s\\S]").replace(/%/g, "[\\s\\S]*")}$`, "u");

function client() {
  return {
    from(table: string) {
      const filters: ((row: Record<string, string>) => boolean)[] = [];
      let columns = "";
      let head = false;
      let limit = Number.POSITIVE_INFINITY;
      let orderBy: [string, boolean][] = [];
      const builder = {
        select(cols: string, options?: { head?: boolean }) {
          columns = cols;
          head = options?.head ?? false;
          return builder;
        },
        is: () => builder,
        or: () => builder,
        contains: () => builder,
        eq(column: string, value: string) {
          if (column === "source_type") filters.push((r) => r.source_type === value);
          return builder;
        },
        like(column: string, pattern: string) {
          const re = likeToRegex(pattern);
          filters.push((r) => re.test(r[column] ?? ""));
          return builder;
        },
        gte(column: string, value: string) {
          if (column === "id") filters.push((r) => r.id >= value);
          return builder;
        },
        gt(column: string, value: string) {
          if (column === "id") filters.push((r) => r.id > value);
          return builder;
        },
        lt(column: string, value: string) {
          if (column === "id") filters.push((r) => r.id < value);
          return builder;
        },
        order(column: string, options?: { ascending?: boolean }) {
          orderBy.push([column, options?.ascending ?? true]);
          return builder;
        },
        limit(n: number) {
          limit = n;
          return builder;
        },
        then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
          const answer = () => {
            if (head) return h.failCount ? { count: null, error: { message: "canceling statement due to statement timeout" }, status: 500 } : { count: 0, error: null, status: 200 };
            if (table !== "job_postings") return { data: [], error: null };
            h.jobReads += 1;
            if (h.failRead) return { data: null, error: { message: "canceling statement due to statement timeout" } };
            const rows = (h.jobs as Record<string, string>[]).filter((r) => filters.every((f) => f(r)));
            for (const [column, ascending] of [...orderBy].reverse()) rows.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
            const wanted = columns.split(",").map((c) => c.trim().split(":"));
            const data = rows.slice(0, Math.min(limit, h.cap)).map((r) => Object.fromEntries(wanted.map(([a, b]) => [a, r[b ?? a]])));
            return { data, error: null };
          };
          orderBy = [...orderBy];
          return Promise.resolve(answer()).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/public-read", () => ({ createPublicReadClient: () => client() }));
vi.mock("@/lib/blog/posts", () => ({ getAllPosts: async () => [] }));
// Next's data cache, as a map: what it keeps is kept, and a read that throws is not.
vi.mock("next/cache", () => ({
  unstable_cache: (read: (...args: unknown[]) => Promise<unknown>, keys: string[], options: { revalidate: number }) => async (...args: unknown[]) => {
    h.revalidate.push(options.revalidate);
    const key = JSON.stringify([keys, args]);
    if (!h.cache.has(key)) h.cache.set(key, await read(...args));
    return h.cache.get(key);
  },
}));

import sitemap from "@/app/sitemap";

const LONG = "d".repeat(500);
let next = 0;
/** Ids spread across all sixteen first characters, so no test depends on one part. */
const newId = () => {
  next += 1;
  return `${(next % 16).toString(16)}0000000-0000-4000-8000-${next.toString().padStart(12, "0")}`;
};
const job = (over: Partial<Job> = {}): Job => {
  const id = over.id ?? newId();
  return {
    id, posted_at: new Date(Date.now() - 3_600_000).toISOString(), source_type: "external", title: `Engineer ${id}`, company_name: "Acme", location: "Lagos",
    description: LONG, ...over,
  };
};
const listed = async () => (await sitemap()).map((e) => e.url).filter((u) => /\/jobs\/[0-9a-f-]{36}$/.test(u)).map((u) => u.slice(-36));
const sorted = (ids: string[]) => [...ids].sort();

beforeEach(() => {
  Object.assign(h, { jobs: [], cap: 1000, failRead: false, failCount: false, jobReads: 0 });
  h.cache.clear();
  h.revalidate.length = 0;
  vi.restoreAllMocks();
});

describe("every listable job is listed", () => {
  it("lists more than 1,000 jobs, past the server's per-request row limit", async () => {
    const jobs = [...Array.from({ length: 2500 }, () => job()), ...Array.from({ length: 5 }, () => job({ source_type: "internal" }))];
    h.jobs = jobs;
    const urls = await listed();
    expect(urls).toHaveLength(2505);
    expect(sorted(urls)).toEqual(sorted(jobs.map((j) => j.id)));
  });

  it("loses nothing when the server's row limit is below the page size", async () => {
    h.cap = 7;
    const jobs = Array.from({ length: 400 }, () => job());
    h.jobs = jobs;
    expect(sorted(await listed())).toEqual(sorted(jobs.map((j) => j.id)));
  });

  it("newest first", async () => {
    const old = job({ posted_at: "2026-12-01T00:00:00.000Z" });
    const fresh = job({ posted_at: "2026-12-20T00:00:00.000Z" });
    h.jobs = [old, fresh];
    expect(await listed()).toEqual([fresh.id, old.id]);
  });
});

describe("a read that fails is an error, never a sitemap with no jobs", () => {
  it("rejects when the jobs read fails", async () => {
    h.jobs = [job()];
    h.failRead = true;
    await expect(sitemap()).rejects.toThrow(/statement timeout/);
  });

  it("rejects when the read answers with no jobs at all", async () => {
    await expect(sitemap()).rejects.toThrow(/no listable jobs/);
  });

  it("keeps nothing from a failed read: the next call reads again and lists the jobs", async () => {
    const jobs = [job()];
    h.jobs = jobs;
    h.failRead = true;
    await expect(sitemap()).rejects.toThrow();
    h.failRead = false;
    expect(await listed()).toEqual([jobs[0].id]);
  });
});

describe("thin external jobs are left out (owner, 29 Dec)", () => {
  it("leaves out 499 characters and keeps 500; an employer job is never left out", async () => {
    const short = job({ description: "d".repeat(499) });
    const enough = job({ description: "d".repeat(500) });
    const lines = job({ description: "line\n".repeat(100) });
    const employer = job({ source_type: "internal", description: "short" });
    h.jobs = [short, enough, lines, employer];
    expect(sorted(await listed())).toEqual(sorted([enough.id, lines.id, employer.id]));
  });

  it("lists a repeated title, company and place once, across parts: the newest, then the lower id, whatever the case", async () => {
    const same = { title: "Data Analyst", company_name: "Zed Ltd", location: "Abuja" };
    const older = job({ ...same, id: "f0000000-0000-4000-8000-000000000001", posted_at: "2026-12-01T00:00:00.000Z" });
    const newest = job({ ...same, id: "90000000-0000-4000-8000-000000000001", posted_at: "2026-12-20T00:00:00.000Z", title: "DATA analyst", company_name: "ZED LTD" });
    const tie = job({ ...same, id: "a0000000-0000-4000-8000-000000000001", posted_at: "2026-12-20T00:00:00.000Z" });
    const elsewhere = job({ ...same, location: "Kano", posted_at: "2026-12-02T00:00:00.000Z" });
    const noPlace = [job({ ...same, location: null, id: "10000000-0000-4000-8000-000000000001" }), job({ ...same, location: null, id: "20000000-0000-4000-8000-000000000001" })];
    h.jobs = [older, newest, tie, elsewhere, ...noPlace];
    expect(sorted(await listed())).toEqual(sorted([newest.id, elsewhere.id, noPlace[0].id]));
  });

  it("decides a repeat among jobs long enough to be listed, and never drops employer jobs that repeat", async () => {
    const same = { title: "Nurse", company_name: "Care Co", location: "Lagos" };
    const thinNewer = job({ ...same, posted_at: "2026-12-20T00:00:00.000Z", description: "short" });
    const fullOlder = job({ ...same, posted_at: "2026-12-01T00:00:00.000Z" });
    const employers = [job({ ...same, source_type: "internal" }), job({ ...same, source_type: "internal" })];
    h.jobs = [thinNewer, fullOlder, ...employers];
    expect(sorted(await listed())).toEqual(sorted([fullOlder.id, ...employers.map((j) => j.id)]));
  });
});

describe("one hour of cache", () => {
  it("a second call within the hour reads no jobs", async () => {
    h.jobs = [job()];
    await sitemap();
    const reads = h.jobReads;
    expect(reads).toBeGreaterThan(0);
    await sitemap();
    expect(h.jobReads).toBe(reads);
    expect(new Set(h.revalidate)).toEqual(new Set([3600]));
  });
});

describe("the rest of the file", () => {
  it("claims no last-modified date for static and landing pages", async () => {
    h.jobs = [job()];
    const entries = await sitemap();
    const undated = entries.filter((e) => !/\/(jobs|scholarships|blog)\/[0-9a-z-]{20,}/.test(e.url));
    expect(undated.length).toBeGreaterThan(10);
    expect(undated.filter((e) => e.lastModified !== undefined).map((e) => e.url)).toEqual([]);
    expect(entries.find((e) => e.url.endsWith(h.jobs.length ? (h.jobs[0] as Job).id : ""))?.lastModified).toBeInstanceOf(Date);
  });

  it("logs a landing-page count that fails", async () => {
    h.jobs = [job()];
    h.failCount = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await sitemap();
    expect(log.mock.calls.map(String).filter((l) => l.includes("[sitemap] could not count")).length).toBeGreaterThan(0);
  });
});

describe("the size guard: 20,000 URLs and 4 MB", () => {
  const xmlBytes = (entries: Awaited<ReturnType<typeof sitemap>>) => Buffer.byteLength(resolveRouteData(entries, "sitemap"));

  it("a file at the URL limit stays under 4 MB, and says nothing", async () => {
    h.jobs = Array.from({ length: 19_900 }, () => job());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const entries = await sitemap();
    expect(entries.length).toBeGreaterThan(19_900);
    expect(entries.length).toBeLessThanOrEqual(20_000);
    expect(xmlBytes(entries)).toBeLessThan(4_000_000);
    expect(log.mock.calls.map(String).filter((l) => l.includes("split the sitemap"))).toEqual([]);
  }, 60_000);

  it("says loudly when the file passes the limit, and still lists every job", async () => {
    h.jobs = Array.from({ length: 20_001 }, () => job());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await listed()).toHaveLength(20_001);
    expect(log.mock.calls.map(String).filter((l) => l.includes("split the sitemap"))).toHaveLength(1);
  }, 60_000);
});
