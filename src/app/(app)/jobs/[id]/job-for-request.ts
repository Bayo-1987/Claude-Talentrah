import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { freshnessFloorISO } from "@/lib/jobs/freshness";
import { JOB_DETAIL_COLUMNS } from "@/lib/jobs/job-columns";
import { isJobId } from "@/lib/jobs/job-id";
import { OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";

/**
 * How long the job page waits for any one read, with no retry. Above the database's own 3 s limit for a signed-out reader, so a slow statement comes back with its
 * own error; what this catches is a wait for a connection (up to 10 s) or a request that never returns.
 */
export const JOB_PAGE_READ_LIMIT_MS = 4000;
/** And for all of a client's reads together, because some follow one another (job, assessment, its files, what was submitted). Under the function's 15 s. */
export const JOB_PAGE_DEADLINE_MS = 12000;

const jobPageClient = () => createClient({ limit: { readMs: JOB_PAGE_READ_LIMIT_MS, totalMs: JOB_PAGE_DEADLINE_MS } });

/** One line per failed read: which read, and why. Never a message that could carry an id or an address. */
export function logFailedRead(read: string, error: { code?: string; message?: string }): void {
  const why = /^(Timeout|Abort)Error/.test(error.message ?? "") ? "timeout" : error.code || "no code";
  console.error(`[jobs] read failed: ${read} (${why})`);
}

/** A read the page cannot do without: the request fails (500, and error.tsx) rather than saying something it does not know. */
export function failPage(read: string, error: { code?: string; message?: string }): never {
  logFailedRead(read, error);
  throw new Error("The job page could not be read");
}

/**
 * ONE loader call per request, not two. Next.js runs generateMetadata and the
 * default export in the SAME request and both need this row, so before this
 * fix each visit issued two separate `job_postings` queries — one narrow
 * (metadata's own column list), one `select("*")` (the page's). React's
 * `cache()` is request-scoped memoization: the page's own call hits this same
 * cached result rather than re-querying, and gets the full row for free since
 * metadata's fields are a subset of it.
 *
 * Client created INSIDE the helper, argument is the plain id string, because
 * `cache()` memoizes on ARGUMENT IDENTITY — same reasoning as the sibling SEO
 * landing pages' own `*ForRequest` loaders (scholarships/degree/[level],
 * jobs/remote/[country], jobs/in/[city]).
 *
 * generateMetadata's own notFound() does NOT fix this route's status-code bug
 * by itself — TESTED empirically against a real built server, see
 * (app)/scholarships/degree/[level]/page.tsx's comment on the same call for
 * the full result. The actual fix is this segment (and its ancestors) carrying
 * no loading.tsx at all; this loader exists for the query dedup, and
 * notFound() in generateMetadata is honest (a reader/crawler asking about a
 * missing job shouldn't get that job's own metadata shape back) rather than
 * load-bearing for the status code.
 *
 * ── WHY IT LIVES HERE AND NOT IN page.tsx ─────────────────────────────────
 *
 * `opengraph-image.tsx` needs the same row, and it is a SEPARATE route — its
 * own request, so `cache()` never spans the two and there is no dedup to be
 * had between them. What there IS to keep is one definition of the query:
 * the freshness floor, the `organizations!job_postings_organization_id_fkey`
 * hint, and the user's-own-client-not-service-role decision below are all
 * things a second copy would drift away from. The image card must show
 * exactly the job the page shows, including being absent for exactly the same
 * rows.
 *
 * READ THROUGH THE USER'S OWN CLIENT, never the service role. RLS is what
 * decides whether this posting is visible: an unverified company's listing
 * (0027), and a removed one (0056), are both invisible here for the same
 * reason they are invisible in the feed.
 *
 * A read that FAILS throws. Only an answer with no row means there is no such job: reporting a timeout as "not found"
 * told visitors and search engines that a live job was gone.
 */
export const jobForRequest = cache(async (id: string) => {
  const supabase = await jobPageClient();
  // A segment that is not a UUID cannot name a row, and Postgres refuses it (22P02, answered 400): no query, no row, the page's ordinary 404.
  if (!isJobId(id)) return { supabase, data: null };
  const { data, error } = await supabase
    .from("job_postings")
    /*
     * `organizations(verified)` is joined for ONE reason: the banner (0115).
     * The posting's own visibility is still RLS's decision — this adds no gate
     * — but whether the banner renders is a different, stricter question that
     * the row alone cannot answer.
     *
     * `!job_postings_organization_id_fkey` hints WHICH relationship: 0128
     * added a second FK to organizations (claimed_by_organization_id), so an
     * unhinted embed is ambiguous to PostgREST — this must stay the poster's
     * own org, never the org that claimed some OTHER external row.
     */
    .select(`${JOB_DETAIL_COLUMNS}, organizations!job_postings_organization_id_fkey(verified)`)
    .eq("id", id)
    .gte("posted_at", freshnessFloorISO())
    .maybeSingle();
  if (error) failPage("job", error);
  return { supabase, data };
});

/**
 * 0202 — where a SUPERSEDED duplicate's old URL should go. RLS hides the superseded row from the visitor (so
 * `jobForRequest` finds nothing), and this asks the one question they are allowed to have answered: is there an open
 * replacement, and what is its id. `superseded_job_target` returns only that id, never anything about either row, and
 * returns null unless the replacement is itself open and visible — so a dead end is a 404, not a redirect loop. A FAILED
 * lookup is not a dead end: it throws, so a superseded link is never answered 404 because the database was busy.
 */
export const supersededTargetFor = cache(async (id: string): Promise<string | null> => {
  if (!isJobId(id)) return null;
  const supabase = await jobPageClient();
  const { data, error } = await supabase.rpc("superseded_job_target", { p_id: id });
  if (error) failPage("superseded job", error);
  return typeof data === "string" ? data : null;
});

/**
 * S12 (h) — the company's OTHER visible postings, as much of each as a title needs, so `buildJobPageTitle` can add the
 * country to a title that would otherwise equal a sibling's. One bounded query, memoized per request; read through the
 * visitor's own client, so a hidden (superseded, removed, unlisted) sibling is not a collision. A failed read is "no
 * siblings": the title simply keeps its short place.
 */
export const siblingPostingsFor = cache(async (id: string, companyName: string) => {
  // Fails soft like the rest of the title: any failure, an error answer or a rejected call, is "no siblings", and is logged once (a statement timeout here used to leave no trace).
  try {
    const supabase = await jobPageClient();
    const { data, error } = await supabase
      .from("job_postings")
      .select("title, company_name, location, work_type")
      .eq("company_name", companyName)
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .neq("id", id)
      .limit(300);
    if (error) {
      console.error(`[jobs] could not read the company's other postings: ${error.message}`);
      return [];
    }
    return data ?? [];
  } catch (e) {
    console.error(`[jobs] could not read the company's other postings: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
});
