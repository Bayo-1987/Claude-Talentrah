/**
 * LINK-CHECK-SITEMAP-SIZE: the weekly check samples job and scholarship detail pages instead of fetching thousands of them. The REAL script is run, with a fake `fetch`
 * standing in for the site: no network. Every fetch it makes is recorded, so "how many pages did it check" is counted, not read back from its own output.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const SITE = "https://site.test";
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const job = (n: number) => `${SITE}/jobs/${uuid(n)}`;
const scholarship = (n: number) => `${SITE}/scholarships/${uuid(n)}`;
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

/** Pages that look like detail pages and are not: each must be checked on every run. */
const NOT_DETAILS = [
  "/", "/about", "/jobs", "/jobs/remote", "/jobs/remote/nigeria", "/jobs/in/lagos", "/scholarships", "/scholarships/fully-funded", "/scholarships/degree/msc",
  "/scholarships/apply-now", "/blog", "/blog/a-post",
].map((p) => `${SITE}${p === "/" ? "/" : p}`);

interface Site {
  sitemap: string[];
  /** Links on a page, by URL. A page not named here is a 200 with no links. */
  links?: Record<string, string[]>;
  /** URLs that answer 404. */
  dead?: (url: string) => boolean;
}

interface Run {
  fetched: string[];
  output: string;
  exitCode: number;
}

async function run(site: Site, env: { sample?: string; seed?: string } = {}): Promise<Run> {
  vi.resetModules();
  const fetched: string[] = [];
  const lines: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = String(input);
    if (url === `${SITE}/sitemap.xml`) return new Response(`<urlset>${site.sitemap.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`, { status: 200 });
    fetched.push(url);
    if (site.dead?.(url)) return new Response("gone", { status: 404 });
    return new Response((site.links?.[url] ?? []).map((href) => `<a href="${href}">x</a>`).join(""), { status: 200 });
  });
  vi.stubEnv("LINK_CHECK_SITEMAP_URL", `${SITE}/sitemap.xml`);
  vi.stubEnv("LINK_CHECK_SAMPLE", env.sample ?? "");
  vi.stubEnv("LINK_CHECK_SEED", env.seed ?? "");
  vi.spyOn(console, "log").mockImplementation((...args) => void lines.push(args.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...args) => void lines.push(args.join(" ")));
  const before = process.exitCode;
  process.exitCode = 0;
  await import("../../scripts/check-broken-links");
  await vi.waitFor(() => expect(lines.join("\n")).toContain("SUMMARY:"), { timeout: 20_000 });
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = before;
  return { fetched, output: lines.join("\n"), exitCode };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const isJob = (u: string) => /^https:\/\/site\.test\/jobs\/[0-9a-f-]{36}$/.test(u);
const isScholarship = (u: string) => /^https:\/\/site\.test\/scholarships\/[0-9a-f-]{36}$/.test(u);
const jobsFetched = (r: Run) => new Set(r.fetched.filter(isJob));
const scholarshipsFetched = (r: Run) => new Set(r.fetched.filter(isScholarship));

/** 300 listed jobs and 150 listed scholarships; every page links to jobs the sitemap does not list (ids from 1000) and to one that it does. */
const big = (): Site => {
  const sitemap = [...NOT_DETAILS, ...range(1, 300).map(job), ...range(1, 150).map(scholarship)];
  const links: Record<string, string[]> = {};
  sitemap.forEach((u, i) => (links[u] = [job(1000 + i), job((i % 300) + 1), `${u}/go`]));
  return { sitemap, links };
};

describe("the cap", () => {
  it("defaults to at most 100 job and 100 scholarship pages across the sitemap pass AND the crawl pass", async () => {
    const r = await run(big(), { seed: "a" });
    expect(jobsFetched(r).size).toBe(100);
    expect(scholarshipsFetched(r).size).toBe(100);
    expect(r.fetched.filter(isJob).length, "no detail page is fetched twice").toBe(100);
  });

  it("gives what links do not use back to listed pages, so a run checks the full cap", async () => {
    const r = await run({ sitemap: range(1, 30).map(job) }, { sample: "10", seed: "a" });
    expect(jobsFetched(r).size).toBe(10);
    expect(r.output).toContain("Job detail pages: 10 checked, 20 skipped");
  });

  it("keeps a share for job pages only a link leads to (not in the sitemap)", async () => {
    const r = await run(big(), { seed: "a" });
    const linkedOnly = [...jobsFetched(r)].filter((u) => Number.parseInt(u.slice(-12), 16) >= 1000);
    expect(linkedOnly.length).toBe(20);
  });

  it("never skips a page that is not a detail page", async () => {
    const site = big();
    const r = await run(site, { seed: "a", sample: "1" });
    for (const url of NOT_DETAILS) expect(r.fetched, url).toContain(url);
    // Every link from a checked page that is not itself a detail page is followed.
    for (const page of r.fetched.filter((u) => site.sitemap.includes(u))) expect(r.fetched).toContain(`${page}/go`);
    expect(jobsFetched(r).size).toBe(1);
    expect(scholarshipsFetched(r).size).toBe(1);
  });

  it("does not sample another site's pages of the same shape", async () => {
    const external = range(1, 5).map((n) => `https://elsewhere.test/jobs/${uuid(n)}`);
    const r = await run({ sitemap: [`${SITE}/about`], links: { [`${SITE}/about`]: external } }, { sample: "1", seed: "a" });
    for (const url of external) expect(r.fetched).toContain(url);
  });

  it("0 checks every page", async () => {
    const r = await run(big(), { sample: "0" });
    expect(jobsFetched(r).size).toBeGreaterThan(300);
    expect(scholarshipsFetched(r).size).toBe(150);
    expect(r.output).not.toMatch(/[1-9]\d* skipped/);
  });

  it("LINK_CHECK_SAMPLE sets the cap; a value that is not a whole number falls back to 100 and says so", async () => {
    expect(jobsFetched(await run(big(), { sample: "7", seed: "a" })).size).toBe(7);
    const bad = await run(big(), { sample: "lots", seed: "a" });
    expect(jobsFetched(bad).size).toBe(100);
    expect(bad.output).toMatch(/LINK_CHECK_SAMPLE.*not a whole number/);
  });
});

describe("the sample", () => {
  const sorted = (r: Run) => [...jobsFetched(r), ...scholarshipsFetched(r)].sort();

  it("is the same for the same seed, whatever order the sitemap lists pages in, and different for another seed", async () => {
    const site = big();
    const first = sorted(await run(site, { seed: "2026-12-29" }));
    const again = sorted(await run({ ...site, sitemap: [...site.sitemap].reverse() }, { seed: "2026-12-29" }));
    const other = sorted(await run(site, { seed: "2027-01-05" }));
    expect(again).toEqual(first);
    expect(other).not.toEqual(first);
  });

  it("takes its seed from the UTC date when none is given, and prints it with the cap", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const r = await run(big());
    expect(r.output).toContain(`seed ${today}`);
    expect(r.output).toContain("at most 100");
    expect(sorted(r)).toEqual(sorted(await run(big(), { seed: today })));
  });
});

describe("what a run says and how it ends", () => {
  it("prints checked and skipped counts per type, and does not call skipped pages OK", async () => {
    const r = await run({ sitemap: [`${SITE}/about`, ...range(1, 30).map(job), ...range(1, 12).map(scholarship)] }, { sample: "10", seed: "a" });
    expect(r.output).toContain("Job detail pages: 10 checked, 20 skipped");
    expect(r.output).toContain("Scholarship detail pages: 10 checked, 2 skipped");
    expect(r.output).toContain("All 21 internal URLs checked are OK");
    expect(r.output).toContain("22 detail page(s) were NOT checked this run");
    expect(r.output).toMatch(/SUMMARY:.*Not checked: 20 job and 2 scholarship detail pages/);
    expect(r.exitCode).toBe(0);
  });

  it("fails the run when a sampled page is broken", async () => {
    const r = await run({ sitemap: [`${SITE}/about`, ...range(1, 30).map(job)], dead: isJob }, { sample: "10", seed: "a" });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain("BROKEN (HTTP 404)");
  });

  it("fails the run when the broken page is one only a link leads to", async () => {
    const r = await run({ sitemap: [`${SITE}/about`, ...range(1, 30).map(job)], links: { [`${SITE}/about`]: [job(999)] }, dead: (u) => u === job(999) }, { sample: "10", seed: "a" });
    expect(r.exitCode).toBe(1);
  });
});

describe("the detail-page shapes", () => {
  it("are the two the sitemap writes", () => {
    const sitemap = readFileSync(join(process.cwd(), "src/app/sitemap.ts"), "utf8");
    expect(sitemap).toContain("url: absoluteUrl(`/jobs/${id}`)");
    expect(sitemap).toContain("url: absoluteUrl(`/scholarships/${row.id}`)");
  });
});
