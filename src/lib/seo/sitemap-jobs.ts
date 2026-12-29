import "server-only";
import { unstable_cache } from "next/cache";
import { freshnessFloorISO } from "@/lib/jobs/freshness";
import { OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";
import { createPublicReadClient } from "@/lib/supabase/public-read";

/**
 * SITEMAP-CAP: the jobs /sitemap.xml lists, as [id, posted_at], newest first.
 *
 * Every listable job, except thin outside ones (owner, 29 Dec 2026): an external posting with a description under 500 characters, or one repeating another's title, company
 * and place (the newest is listed, then the lower id). Employer jobs are never left out by that rule. Read as a signed-out visitor, so the access rules keep out what a
 * crawler could not open (unverified organisations, superseded duplicates).
 *
 * NOT CUT AT THE SERVER'S ROW LIMIT: external rows are read in 16 parts by the first character of the id, each paged by id until an EMPTY page, so a limit below the page
 * size loses nothing. Descriptions are never downloaded: the database applies the length test.
 *
 * NEVER WITHOUT JOBS: any failed read throws, and so does an empty result. A thrown read is not cached; once a list is held, a failed refresh keeps serving it.
 */
export const SITEMAP_CACHE_SECONDS = 3600;
/** One sitemap file may hold this many URLs before it has to be split (Vercel refuses a response over 4.5 MB, near 23,000 URLs at this file's size per URL). */
export const SITEMAP_MAX_URLS = 20_000;

/** LIKE `_` is one character, newline included, so this holds when the description has at least 500 characters. */
const LONG_ENOUGH = `${"_".repeat(500)}%`;
const PAGE = 1000;
const HEX = "0123456789abcdef";
const PARTS_AT_ONCE = 4;
const partStart = (part: number) => `${HEX[part]}0000000-0000-0000-0000-000000000000`;

type Listed = { i: string; p: string };
type Page<Row> = PromiseLike<{ data: Row[] | null; error: { message: string } | null }>;

async function readAll<Row extends Listed>(page: (after: string | null) => Page<Row>): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await page(after);
    if (error || !data) throw new Error(`[sitemap] could not read jobs: ${error?.message ?? "no data"}`);
    if (data.length === 0) return rows;
    rows.push(...data);
    after = data[data.length - 1].i;
  }
}

const newestFirst = (a: Listed, b: Listed) => Date.parse(b.p) - Date.parse(a.p) || (a.i < b.i ? -1 : a.i > b.i ? 1 : 0);

async function readSitemapJobs(): Promise<[id: string, postedAt: string][]> {
  const supabase = createPublicReadClient();
  const floor = freshnessFloorISO();

  const employer = readAll((after) => {
    const query = supabase
      .from("job_postings")
      .select("i:id, p:posted_at")
      .eq("source_type", "internal")
      // 0107: unlisted postings are never in the sitemap.
      .is("unlisted_at", null)
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .gte("posted_at", floor)
      .order("id")
      .limit(PAGE);
    return after ? query.gt("id", after) : query;
  });

  const externalPart = (part: number) =>
    readAll((after) => {
      let query = supabase
        .from("job_postings")
        .select("i:id, p:posted_at, t:title, c:company_name, l:location")
        .eq("source_type", "external")
        .is("unlisted_at", null)
        .eq("status", "open")
        .or(OPEN_UNEXPIRED_FILTER)
        .gte("posted_at", floor)
        .like("description", LONG_ENOUGH)
        .order("id")
        .limit(PAGE);
      query = after ? query.gt("id", after) : query.gte("id", partStart(part));
      return part < HEX.length - 1 ? query.lt("id", partStart(part + 1)) : query;
    });

  const readExternal = async () => {
    const rows: Awaited<ReturnType<typeof externalPart>> = [];
    for (let first = 0; first < HEX.length; first += PARTS_AT_ONCE) {
      const parts = await Promise.all(Array.from({ length: PARTS_AT_ONCE }, (_, i) => externalPart(first + i)));
      rows.push(...parts.flat());
    }
    return rows;
  };

  const [employerRows, externalRows] = await Promise.all([employer, readExternal()]);

  // Repeats can fall in different parts, so they are decided once every part is in.
  const kept = new Map<string, (typeof externalRows)[number]>();
  for (const row of externalRows) {
    const key = JSON.stringify([row.t, row.c, row.l ?? ""].map((v) => v.toLowerCase()));
    const other = kept.get(key);
    if (!other || newestFirst(row, other) < 0) kept.set(key, row);
  }

  const jobs = [...employerRows, ...kept.values()].sort(newestFirst);
  if (jobs.length === 0) throw new Error("[sitemap] no listable jobs: refusing to serve a sitemap without them");
  return jobs.map((job) => [job.i, job.p]);
}

/** Held for an hour and shared by every request. Built per call, so that nothing touches `next/cache` when this module is only imported. */
export const sitemapJobs = (): Promise<[id: string, postedAt: string][]> => unstable_cache(readSitemapJobs, ["sitemap-jobs"], { revalidate: SITEMAP_CACHE_SECONDS })();
