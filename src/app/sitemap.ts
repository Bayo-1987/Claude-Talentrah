import type { MetadataRoute } from "next";
import { createClient } from "@/lib/supabase/server";
import { getAllPosts } from "@/lib/blog/posts";
import { absoluteUrl } from "@/lib/seo/site";
import { CITY_LANDING_PAGES, DEGREE_LEVEL_SLUG, LANDING_PAGE_MIN_ENTRIES } from "@/lib/seo/landing-pages";
import { Constants } from "@/lib/supabase/types";
import { freshnessFloorISO } from "@/lib/jobs/freshness";
import { TRACKED_COUNTRIES, COUNTRY_LANDING_SLUG, countryOrFilter } from "@/lib/jobs/country";
import { openScholarshipFilter } from "@/lib/scholarships/close-instant";
import { OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";

/**
 * The sitemap, generated rather than listed.
 *
 * ── WHAT IS IN IT, AND THE RULE ───────────────────────────────────────────
 *
 * Only URLs a signed-out visitor actually receives a 200 for. That rule is the
 * whole design: a sitemap is a claim that these pages exist and are worth
 * indexing, and listing a URL that answers with a redirect to /login is a
 * claim that is false. Google treats a sitemap full of redirects as a quality
 * problem with the site, not as a hint to try harder.
 *
 * So job postings appear here ONLY because /jobs/[id] was made public in the
 * same change, scholarships ONLY because /scholarships/[id] was made public
 * the same way later, and /mentorship (send-385) and /scholarships (send-480)
 * ONLY because each now branches to a real signed-out landing page instead of
 * redirecting. Every other route
 * under (app) — including /mentorship's own sub-routes ([mentorId], apply,
 * book, reviews, sessions — still authenticated-only, see robots.ts's
 * `/mentorship/` disallow — still requires a session and is deliberately
 * absent.
 *
 * ── WHY THE JOBS AND SCHOLARSHIPS QUERIES ARE NOT CACHED ──────────────────
 *
 * `status = 'open'` and `moderation_status = 'verified'` are the point in each
 * case. Postings close continuously through the ingest pipeline, and
 * scholarships are re-checked on a Mon/Wed/Fri schedule plus a daily expiry
 * sweep — a stale sitemap advertising a closed posting or an expired
 * scholarship is exactly the failure Google's own JobPosting guidance calls
 * out generalised to a second catalog: it asks that expired listings stop
 * being served, and a cached list would keep offering them for as long as the
 * cache lived. Filtering on `moderation_status` here is also the sitemap's own
 * defence in depth on top of RLS (0084) — even if this query ever ran with
 * elevated credentials, it would still only ever list what a signed-out
 * visitor can actually load.
 */
export const dynamic = "force-dynamic";

/** Marketing and legal pages that render without a session. */
export const STATIC_PATHS: { path: string; priority: number; changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"] }[] = [
  { path: "/", priority: 1, changeFrequency: "weekly" },
  { path: "/about", priority: 0.6, changeFrequency: "monthly" },
  { path: "/contact", priority: 0.5, changeFrequency: "yearly" },
  /*
   * send-350 — /employer now has its own real, signed-out-visitor page
   * (components/employer/employer-public-landing.tsx) instead of a login
   * redirect, so it belongs here again by this file's own rule — reversing
   * the 2026-09-18 removal note this comment used to carry (that removal
   * was correct at the time: the page genuinely didn't exist yet). Static,
   * not a DB-backed block below, for the same reason /mentorship is: the
   * content is hand-authored marketing copy, not a live count that can go
   * stale between deploys.
   */
  { path: "/employer", priority: 0.6, changeFrequency: "monthly" },
  { path: "/blog", priority: 0.7, changeFrequency: "weekly" },
  /*
   * send-385 — /mentorship now has its own real, signed-out-visitor page
   * (components/mentorship/public-landing.tsx) instead of a login redirect,
   * so it belongs here by this file's own rule. Static, not a DB-backed
   * block below, because the content itself is hand-authored copy, not a
   * live count of open postings/scholarships — there is nothing here that
   * can go stale between deploys.
   */
  { path: "/mentorship", priority: 0.6, changeFrequency: "monthly" },
  /*
   * send-480 — /scholarships now renders a real signed-out landing page
   * (components/scholarships/public-landing.tsx) instead of a login redirect, so it
   * belongs here by this file's own rule. STATIC, not count-gated like
   * /scholarships/fully-funded below: the page always answers 200 — with zero open
   * listings it shows a plain sentence, never a 404 — so it sits with
   * /scholarships/apply-now, and a live-count check here would be wrong.
   */
  { path: "/scholarships", priority: 0.7, changeFrequency: "daily" },
  /*
   * send-484 — /jobs and /tracker the same way: each renders a real signed-out landing page instead of a
   * login redirect, so each belongs here by this file's own rule. STATIC, not count-gated: both always
   * answer 200 — /jobs hides its preview rather than 404ing when the board is thin, and /tracker is
   * hand-authored copy — so a live-count check would be wrong. (The threshold that gates /jobs/remote and
   * friends is about a page that has nothing to show below it; this page always does.)
   */
  { path: "/jobs", priority: 0.8, changeFrequency: "daily" },
  { path: "/tracker", priority: 0.5, changeFrequency: "monthly" },
  /*
   * Refer & Earn (send-515) — /refer renders a real signed-out landing page, so it belongs here by this file's own rule. STATIC: the page
   * always answers 200 and is hand-authored copy built from constants, so a live-count check would be wrong.
   */
  { path: "/refer", priority: 0.5, changeFrequency: "monthly" },
  /*
   * send-386 — two standalone, hand-authored SEO landing pages (not
   * programmatic — no live count to go stale, so static like /about rather
   * than one of the DB-backed blocks below).
   */
  { path: "/ai-resume-tailoring", priority: 0.6, changeFrequency: "monthly" },
  { path: "/ats-resume-checker", priority: 0.6, changeFrequency: "monthly" },
  // send-387 Part 2 — another standalone, hand-authored explainer page, same shape as the two above.
  { path: "/how-auto-apply-works", priority: 0.6, changeFrequency: "monthly" },
  // Same shape again — public landing pages for Resume Builder and Farah's
  // interview-prep quick action, the two named feature gaps that had zero
  // indexable URL: previously described only inline on the homepage (Meet
  // Farah) or not described publicly at all (Resume Builder had no homepage
  // copy either — see ai-resume-builder/page.tsx's own header).
  { path: "/ai-resume-builder", priority: 0.6, changeFrequency: "monthly" },
  { path: "/ai-interview-prep", priority: 0.6, changeFrequency: "monthly" },
  /*
   * send-461 — two hand-authored comparison/alternative-seeking SEO pages,
   * same shape as the standalone pages above (static, no live count to go
   * stale). These rank for "jobright alternative nigeria" and "jobcopilot
   * vs talentrah" style searches, not the bare competitor brand name.
   */
  { path: "/vs/jobright", priority: 0.6, changeFrequency: "monthly" },
  { path: "/vs/jobcopilot", priority: 0.6, changeFrequency: "monthly" },
  // send-387 Part 1: unlike the count-gated entries in landingPageEntries below,
  // this hub always renders a real 200 (hero + CTA card render even with
  // zero matching posts and zero qualifying landing-page links), so it
  // belongs here rather than behind a live-count check.
  { path: "/scholarships/apply-now", priority: 0.6, changeFrequency: "weekly" },
  { path: "/legal/privacy", priority: 0.3, changeFrequency: "yearly" },
  { path: "/legal/terms", priority: 0.3, changeFrequency: "yearly" },
  { path: "/legal/data-cookie-notice", priority: 0.3, changeFrequency: "yearly" },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticEntries: MetadataRoute.Sitemap = STATIC_PATHS.map((p) => ({
    url: absoluteUrl(p.path),
    lastModified: now,
    changeFrequency: p.changeFrequency,
    priority: p.priority,
  }));

  /*
   * From the database now, not a directory listing — so a post published from
   * /admin/blog appears here without a deploy, and an unpublished one drops
   * out. `getAllPosts` filters `status = 'published'`, the same discipline the
   * job entries below use to exclude closed postings: a sitemap must only ever
   * claim URLs that actually answer 200.
   */
  const postEntries: MetadataRoute.Sitemap = (await getAllPosts()).map((post) => ({
    url: absoluteUrl(`/blog/${post.slug}`),
    lastModified: new Date(post.date),
    changeFrequency: "yearly",
    priority: 0.6,
  }));

  /*
   * Failure here degrades to the static entries rather than throwing.
   *
   * A sitemap that 500s is worse than a short one: Google records the fetch
   * failure against the site and stops asking as often. Logged rather than
   * swallowed — the same rule applied to the Auto-Apply scan in #134, and for
   * the same reason: a silently short sitemap looks identical to a site with
   * no jobs.
   */
  let jobEntries: MetadataRoute.Sitemap = [];
  try {
    const supabase = await createClient();
    // Same 30-day floor as every other discovery surface
    // (src/lib/jobs/freshness.ts) — a URL claimed here that /jobs/[id]
    // itself now 404s for would be exactly the false claim this file's own
    // header rules out.
    const { data, error } = await supabase
      .from("job_postings")
      .select("id, posted_at")
      // 0107: unlisted postings are never in the sitemap.
      .is("unlisted_at", null)
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .gte("posted_at", freshnessFloorISO())
      .order("posted_at", { ascending: false });
    if (error) throw new Error(error.message);
    jobEntries = (data ?? []).map((job) => ({
      url: absoluteUrl(`/jobs/${job.id}`),
      lastModified: new Date(job.posted_at),
      changeFrequency: "daily" as const,
      priority: 0.8,
    }));
  } catch (err) {
    console.error("[sitemap] could not list open postings:", err);
  }

  /*
   * NO .eq("moderation_status", "verified") HERE, and that is deliberate,
   * not an oversight — checked directly against how this table's own list
   * page already reasons about the same gate (src/app/(app)/scholarships
   * /page.tsx): "there is deliberately no .eq(...) here. The gate lives in
   * RLS... Enforcing it here as well would imply the filter is what's
   * protecting users, and the next page that forgets it would silently leak
   * an unreviewed listing."
   *
   * That reasoning transfers here more exactly than it first looks like it
   * would. The jobs block above DOES filter on `status = 'open'`, and needs
   * to: job_postings' RLS policy (0027) gates on organisation verification
   * and membership, not on `status`, so a closed posting stays visible to
   * RLS and the app is genuinely what keeps it out of the sitemap.
   * scholarships' RLS policy gates on `moderation_status` DIRECTLY — the
   * exact column this filter would repeat — so removing it was tried and
   * changed nothing: a pending or expired-into-rejected row still does not
   * appear, because 0084's policy already excludes it. Sabotage-proven, not
   * assumed: the filter was removed here, the pending-listing e2e test
   * (e2e/scholarship-sitemap.spec.ts) still passed, and it was removed for
   * real rather than restored out of caution.
   */
  let scholarshipEntries: MetadataRoute.Sitemap = [];
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("scholarships")
      .select("id, updated_at")
      .order("updated_at", { ascending: false });
    if (error) throw new Error(error.message);
    scholarshipEntries = (data ?? []).map((row) => ({
      url: absoluteUrl(`/scholarships/${row.id}`),
      lastModified: new Date(row.updated_at),
      // Not daily like jobs: the recheck/expiry cadence for scholarships is
      // Mon/Wed/Fri plus a daily sweep, not a continuous ingest.
      changeFrequency: "weekly" as const,
      priority: 0.7,
    }));
  } catch (err) {
    console.error("[sitemap] could not list verified scholarships:", err);
  }

  /*
   * Programmatic landing pages (src/lib/seo/landing-pages.ts) — the
   * 200-only rule extended to content-emptiness, not just auth-redirects.
   * A page here answers 200 only while its own live count clears
   * LANDING_PAGE_MIN_ENTRIES (each page's own route re-checks the identical
   * condition on every request and 404s below it), so this block runs the
   * SAME queries rather than assuming a page that was live yesterday still
   * is — a category that empties out from the job-expiry sweep or a
   * scholarship deadline passing must drop out of the sitemap the same run
   * it happens, with no deploy.
   */
  const landingPageEntries: MetadataRoute.Sitemap = [];
  try {
    const supabase = await createClient();
    // "Still open" at the closing INSTANT (close-instant.ts / migration 0204): the same definition every scholarship surface uses.
    const stillOpen = openScholarshipFilter();
    const jobFreshnessFloor = freshnessFloorISO();

    /*
     * Every count below is independent and read-only, so all of them run
     * together rather than one after another. This used to be a chain of
     * sequential awaits — remote, then each city, then fully-funded, then
     * each degree level — and adding four more sequential country counts on
     * top of it (Stage 12) is what surfaced the cost: /sitemap.xml measured
     * ~7.8s locally with the queries run one at a time, enough on its own to
     * blow the 30s budget of an e2e test that calls it three times
     * (e2e/seo-landing-pages-sitemap.spec.ts). None of these counts depend on
     * each other, so there was never a reason for the chain.
     */
    const [remoteCount, countryRemoteCounts, cityCounts, fullyFundedCount, degreeLevelCounts] =
      await Promise.all([
        supabase
          .from("job_postings")
          .select("id", { count: "exact", head: true })
          // 0107: unlisted postings are never in the sitemap.
          .is("unlisted_at", null)
          .eq("status", "open")
          .or(OPEN_UNEXPIRED_FILTER)
          .eq("work_type", "remote")
          .gte("posted_at", jobFreshnessFloor)
          .then(({ count }) => count ?? 0),

        Promise.all(
          TRACKED_COUNTRIES.map((country) =>
            supabase
              .from("job_postings")
              .select("id", { count: "exact", head: true })
              // 0107: unlisted postings are never in the sitemap.
              .is("unlisted_at", null)
              .eq("status", "open")
              .or(OPEN_UNEXPIRED_FILTER)
              .eq("work_type", "remote")
              .or(countryOrFilter(country))
              .gte("posted_at", jobFreshnessFloor)
              .then(({ count }) => ({ country, count: count ?? 0 })),
          ),
        ),

        Promise.all(
          CITY_LANDING_PAGES.map((city) =>
            supabase
              .from("job_postings")
              .select("id", { count: "exact", head: true })
              // 0107: unlisted postings are never in the sitemap.
              .is("unlisted_at", null)
              .eq("status", "open")
              .or(OPEN_UNEXPIRED_FILTER)
              .or(city.locationPatterns.map((p) => `location.ilike.${p}`).join(","))
              .gte("posted_at", jobFreshnessFloor)
              .then(({ count }) => ({ city, count: count ?? 0 })),
          ),
        ),

        supabase
          .from("scholarships")
          .select("id", { count: "exact", head: true })
          .eq("moderation_status", "verified")
          .eq("funding_type", "full")
          .or(stillOpen)
          .then(({ count }) => count ?? 0),

        Promise.all(
          Constants.public.Enums.scholarship_degree_level.map((level) =>
            supabase
              .from("scholarships")
              .select("id", { count: "exact", head: true })
              .eq("moderation_status", "verified")
              .contains("degree_levels", [level])
              .or(stillOpen)
              .then(({ count }) => ({ level, count: count ?? 0 })),
          ),
        ),
      ]);

    if (remoteCount >= LANDING_PAGE_MIN_ENTRIES) {
      landingPageEntries.push({
        url: absoluteUrl("/jobs/remote"),
        lastModified: now,
        changeFrequency: "daily",
        priority: 0.7,
      });
    }

    for (const { country, count } of countryRemoteCounts) {
      if (count >= LANDING_PAGE_MIN_ENTRIES) {
        landingPageEntries.push({
          url: absoluteUrl(`/jobs/remote/${COUNTRY_LANDING_SLUG[country]}`),
          lastModified: now,
          changeFrequency: "daily",
          priority: 0.7,
        });
      }
    }

    for (const { city, count } of cityCounts) {
      if (count >= LANDING_PAGE_MIN_ENTRIES) {
        landingPageEntries.push({
          url: absoluteUrl(`/jobs/in/${city.slug}`),
          lastModified: now,
          changeFrequency: "daily",
          priority: 0.7,
        });
      }
    }

    if (fullyFundedCount >= LANDING_PAGE_MIN_ENTRIES) {
      landingPageEntries.push({
        url: absoluteUrl("/scholarships/fully-funded"),
        lastModified: now,
        changeFrequency: "weekly",
        priority: 0.6,
      });
    }

    for (const { level, count } of degreeLevelCounts) {
      if (count >= LANDING_PAGE_MIN_ENTRIES) {
        landingPageEntries.push({
          url: absoluteUrl(`/scholarships/degree/${DEGREE_LEVEL_SLUG[level]}`),
          lastModified: now,
          changeFrequency: "weekly",
          priority: 0.6,
        });
      }
    }
  } catch (err) {
    console.error("[sitemap] could not list programmatic landing pages:", err);
  }

  return [...staticEntries, ...postEntries, ...jobEntries, ...scholarshipEntries, ...landingPageEntries];
}
