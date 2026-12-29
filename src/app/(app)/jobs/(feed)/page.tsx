import Link from "next/link";
import { after } from "next/server";
import { getOptionalUser, requireUser } from "@/lib/auth/require-user";
import { createClient } from "@/lib/supabase/server";
import { persistMatchScores, type ScoredJob } from "@/lib/matching/compute-and-store";
import { scanAndQueue } from "@/lib/auto-apply/queue";
import { AutoApplyToggle } from "@/components/jobs/auto-apply-toggle";
import { EMPTY_RESUME, type StructuredResume } from "@/lib/resume/types";
import { EyebrowLabel } from "@/components/ui";
import { FeedTabs } from "@/components/jobs/feed-tabs";
import { CountryNote } from "@/components/jobs/country-note";
import { recentPageHref } from "@/lib/jobs/feed-href";
import { FilterBar } from "@/components/jobs/filter-bar";
import { FixedFeedHeader } from "@/components/jobs/fixed-feed-header";
import { JobCard } from "@/components/jobs/job-card";
import { Constants, type Tables } from "@/lib/supabase/types";
import { hasVisibleName, visibleName } from "@/lib/profile/name";
import { parseMultiSelect } from "@/lib/jobs/multi-select";
import { buildSuggestionIndex } from "@/lib/jobs/search-suggestions";
import { searchJobs } from "@/lib/jobs/search";
import { isLinkOutPosting } from "@/lib/jobs/link-out";
import { takesApplicationsOffPlatform } from "@/lib/jobs/posting-apply-email";
import { withImportMarkers } from "@/lib/jobs/import-markers";
import { SavedEntryCard } from "@/components/jobs/saved-entry-card";
import {
  buildSavedPostingsQuery,
  loadSavedRows,
  partitionSavedSet,
  savedCapNotice,
  entryMatchesQuery,
  savedEmptyState,
  type SavedEntry,
} from "@/lib/jobs/saved-set";
import { getSiteOrigin } from "@/lib/referrals/url";
import {
  fetchPromotedJobs,
  recordPromotedImpressions,
  PROMOTED_SLOTS,
} from "@/lib/ads/promoted";
import { isJobDateFilter, jobDateFilterSinceISO, JOB_FRESHNESS_WINDOW_DAYS, type JobDateFilter } from "@/lib/jobs/freshness";
import {
  resolveCountryParam,
  countrySuggestion,
  deriveCountry,
  COUNTRY_THIN_THRESHOLD,
  TRACKED_COUNTRIES,
  type TrackedCountry,
} from "@/lib/jobs/country";
import {
  decideCountryFilter,
  recentCountryOrFilter,
  RECENT_PAGE_SIZE,
  type BoardAggregateRow,
} from "@/lib/jobs/recent-pagination";
import {
  FEED_PAGE_SIZE,
  RANK_COLUMNS,
  attachFullRows,
  pageReadIds,
  rankFeedWindow,
  readWindowInChunks,
  selectPage,
  toRankRow,
  type RankRow,
  type RankRowRaw,
} from "@/lib/jobs/feed-window";
import { startFeedTiming } from "@/lib/jobs/feed-timing";
import { fetchListablePending } from "@/lib/auto-apply/listable-pending";
import { getViewerOrganizationIds } from "@/lib/employer/membership";
import { logCountryDefaultEvent } from "@/lib/jobs/country-events";
import { pageMetadata } from "@/lib/seo/site";
import { cachedJobLandingLinks, cachedOpenJobsPreview } from "@/lib/seo/public-jobs-cache";
import { JobsPublicLanding } from "@/components/jobs/public-landing";
import { OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";

/**
 * send-484 — /jobs used to redirect every signed-out visitor to /login (a 307 from proxy.ts, before this
 * page ran). It is now a real public landing page for them, so its metadata branches on auth state exactly
 * as /scholarships' does (send-480). `getOptionalUser()` is React `cache()`d, so this costs nothing beyond
 * the identical call the page below makes in the same request. A signed-in visitor keeps the plain title
 * this page always had — deep-equal-tested in tests/jobs/feed-metadata.test.ts, because an added
 * description or canonical would be a change to the authenticated page's head.
 *
 * Takes no searchParams, deliberately: the canonical is the bare path, so every /jobs?tab=…&q=… variant
 * (crawlable now that the `/jobs$` disallow is gone) collapses into it. No "Nigeria" in the title or
 * description — the audience is going global, and the page only claims what its own rows show.
 */
export async function generateMetadata() {
  const session = await getOptionalUser();
  if (session) return { title: "Jobs — Talentrah" };

  return pageMetadata({
    title: "Open Jobs from Employers and Trusted Job Boards — Talentrah",
    description:
      "Browse open jobs posted on Talentrah or sourced from other job boards, each labelled. Create a free account to see how well each matches your resume.",
    path: "/jobs",
  });
}

type SearchParams = Promise<{
  tab?: string;
  workType?: string;
  seniority?: string;
  q?: string;
  posted?: string;
  country?: string;
  page?: string;
}>;

const VALID_WORK_TYPES: readonly string[] = Constants.public.Enums.work_type;
const VALID_SENIORITIES: readonly string[] = Constants.public.Enums.seniority_level;

/*
 * The interim ceiling on a ranked window (RECOMMENDED_HARD_CAP, docs/jobs-feed-pagination.md) now lives with the ranking in src/lib/jobs/feed-window.ts: it is
 * applied after scoring and ranking there, and only there.
 */

export default async function JobsPage({ searchParams }: { searchParams: SearchParams }) {
  // TEMPORARY (FEED-LATENCY-1): measurement only. Written for ranked tabs, from after() below. See src/lib/jobs/feed-timing.ts to remove it.
  const timing = startFeedTiming();
  /*
   * send-484 — signed-out branch, added ABOVE the existing signed-in body, which is otherwise untouched:
   * same requireUser(), same queries, same markup. A session with no profile row degrades to "signed out"
   * here (getOptionalUser's documented behaviour) rather than redirecting.
   *
   * Failure degrades rather than throws: this page is in the sitemap on the promise of a real 200, so a
   * failed count or listing query hides its own block instead of 500ing, and is logged so a silently
   * empty page is distinguishable from a quiet board. Both reads are anonymous and shared across requests
   * for 10 minutes (src/lib/seo/public-jobs-cache.ts); a failure is never held. The page itself is still
   * dynamic because it reads the session cookie.
   */
  if (!(await getOptionalUser())) {
    const [facetsResult, previewResult] = await Promise.allSettled([cachedJobLandingLinks(), cachedOpenJobsPreview()]);
    if (facetsResult.status === "rejected") {
      console.error("[jobs landing] could not load category counts:", facetsResult.reason);
    }
    if (previewResult.status === "rejected") {
      console.error("[jobs landing] could not load open listings:", previewResult.reason);
    }
    return (
      <JobsPublicLanding
        facets={facetsResult.status === "fulfilled" ? facetsResult.value : []}
        total={previewResult.status === "fulfilled" ? previewResult.value.total : 0}
        jobs={previewResult.status === "fulfilled" ? previewResult.value.jobs : []}
      />
    );
  }

  const { user, profile } = await requireUser();
  const params = await searchParams;
  const tab = params.tab ?? "recommended";
  type WorkType = NonNullable<Tables<"job_postings">["work_type"]>;
  type Seniority = NonNullable<Tables<"job_postings">["seniority"]>;
  /*
   * Multi-select: `?workType=remote,hybrid` — parsed, validated and deduped
   * by the shared helper (src/lib/jobs/multi-select.ts). An empty array means
   * "no filter", same contract every other filter here has; `postingsQuery`
   * below only calls `.in()` when the array is non-empty.
   */
  const workTypes = parseMultiSelect<WorkType>(params.workType, VALID_WORK_TYPES as WorkType[]);
  const seniorities = parseMultiSelect<Seniority>(params.seniority, VALID_SENIORITIES as Seniority[]);
  const q = params.q?.trim() || undefined;
  const posted: JobDateFilter | undefined = isJobDateFilter(params.posted) ? params.posted : undefined;

  /*
   * No country unless the URL names one. Absent = every country; nothing defaults it (not the profile, a cookie, a stored value, the locale or the IP). The profile's
   * country is only OFFERED, as a "Show roles in <country>" link in the filter bar. See resolveCountryParam for the rules (Saved applies none; `country=all` from an
   * old link is read as none and never written again).
   */
  const { country, chosen: chosenCountry, countryState } = resolveCountryParam(params.country, tab);

  /*
   * RECENT-TAB PAGINATION (egress fix). Only Recent, and only when there is
   * no search term.
   *
   * WHY NOT EVERY TAB: Recommended/External/Saved sort by `scored`/
   * `recommendedRankingKey`, both computed by `scoreJobs` over the ENTIRE
   * filtered board in memory — a DB `.range()` on those would silently
   * return an arbitrary, wrongly-ranked subset with no error and no way for
   * a user to tell they aren't seeing their real best matches. Recent sorts
   * by `posted_at`, a real DB column, independent of scoring — the only tab
   * where pushing the limit into the query is actually sound. See
   * docs/jobs-feed-pagination.md for the full writeup, including why
   * Recommended/External/Saved get an interim row cap instead, not real
   * pagination, in this pass.
   *
   * WHY NOT ALSO WHEN SEARCHING: `search_job_postings` (the RPC `searchQuery`
   * below calls) has no LIMIT/OFFSET parameters today, and giving it one is
   * a separate, small piece of work — out of scope here. Recent+search keeps
   * today's behaviour (the full ranked RPC result, unbounded) unchanged.
   */
  const isPaginatedRecent = tab === "recent" && !q;
  /*
   * RANKED TABS (Recommended, External, and any tab that is not Recent or Saved) read their whole filtered window as NARROW rows, rank it in memory, and load full
   * cards only for the 24 of the requested page (src/lib/jobs/feed-window.ts). With a search term the RPC's own unbounded result stands, as it always did, so a
   * search is not paged.
   */
  const usesRankWindow = tab !== "recent" && tab !== "saved";
  const isRankedPaged = usesRankWindow && !q;
  const page = isPaginatedRecent ? Math.max(1, Number(params.page ?? "1") || 1) : 1;
  const recentFrom = (page - 1) * RECENT_PAGE_SIZE;
  const recentTo = recentFrom + RECENT_PAGE_SIZE - 1;

  const supabase = await createClient();

  /*
   * THE POSTINGS QUERY NO LONGER WAITS ON THE RESUME.
   *
   * These three were two awaits: the resume and the applications together,
   * and then the postings query after both. But the postings query needs
   * NEITHER for most tabs — it reads `applications` only on Saved, to turn
   * saved rows into an id filter, and it never reads the resume at all. So on
   * Recommended, External and Recent it was waiting on two round trips for
   * information it does not use.
   *
   * Now the resume is always in flight alongside; the postings query starts
   * immediately except on Saved, where it genuinely cannot be built until the
   * saved ids are known. That one tab keeps the dependency because it has a
   * real one.
   *
   * Each query is wrapped in an async IIFE rather than passed as a bare
   * builder. A Supabase builder is a thenable that fires on `then`, so a
   * builder awaited in two places would issue two requests — `applications`
   * is read here AND inside the Saved branch, which is exactly that shape.
   */
  timing.stamp("start_to_first_read_ms");
  timing.open("first_reads_wall_ms");
  const baseResumeQuery = (async () =>
    supabase
      .from("resumes")
      .select("structured_content")
      .eq("user_id", user.id)
      .eq("is_base", true)
      .maybeSingle())();

  const applicationsQuery = (async () =>
    supabase.from("applications").select("job_posting_id, stage").eq("user_id", user.id))();

  /*
   * Explicit column list, not `.select("*")` — this query has no row limit
   * (every open posting renders as a card, on every load) and `description`
   * alone averages ~5.4 KB of the ~7.3 KB a full row costs, to render a card
   * that only ever shows 280 characters of it (job-card.tsx). Aliased back
   * to `description` from the generated `description_preview` column
   * (migration 0086) so nothing downstream — JobCard, search, matching —
   * needs to know the difference; `/jobs/[id]` still fetches the real
   * column in full for the page that actually renders it.
   */
  // A single string literal, not `+`-concatenated pieces — Supabase's
  // `.select()` type inference reads the LITERAL TYPE of its argument, and
  // `+` between string literals widens to plain `string` even under
  // `as const` (confirmed: concatenation fell back to `GenericStringError`
  // here). One literal keeps the aliased `description` typechecking as
  // `Tables<"job_postings">`.
  const FEED_COLUMNS =
    "id, source_type, organization_id, title, company_name, company_logo_url, location, work_type, employment_type, seniority, years_experience_min, description:description_preview, structured_jd, external_url, external_source, status, posted_at, last_checked_at, dedup_fingerprint, created_at, expires_at, expires_at_source, removed_at, removal_reason, removed_by, salary_min, salary_max, salary_currency, salary_unit, import_feed_id, apply_email, apply_link_kind, apply_link_host";

  /*
   * The Recent tab's own board-WIDE columns — for aggregate reads only
   * (the country filter menu's per-country counts, and the search-suggestion
   * index), never for rendering a card. A separate literal, not FEED_COLUMNS
   * sliced down at runtime, for the exact reason FEED_COLUMNS above is one
   * literal and not built by concatenation: Supabase's .select() reads the
   * LITERAL TYPE of its argument.
   */
  const BOARD_AGGREGATE_COLUMNS = "title, company_name, location, external_source, work_type, structured_jd";

  function postingsQuery(viewerOrgIds: string[]) {
    let query = supabase
      .from("job_postings")
      .select(FEED_COLUMNS)
      /*
       * 0107: an unlisted posting is reachable by direct link only, so it is
       * excluded from this feed — EXCEPT for the org that posted it, OR for a
       * posting Path 3 (0119) has individually approved for the public feed.
       *
       * The unconditional `.is("unlisted_at", null)` this replaces was wrong,
       * and wrong in a way an employer could not have diagnosed. Minting is
       * automatic: it happens on the next Jobs Posted render, with no action
       * from them and nothing on screen tying it to this feed. So the job they
       * had just posted would disappear from their own seeker feed minutes
       * later, for a reason invisible from either page. 0027's member clause
       * exists precisely so an employer keeps sight of their own postings; a
       * page-level filter that overrides it re-opens that hole above the
       * database rather than in it.
       *
       * `admin_review_decision.eq.approved` (found live 2026-09-10) is the
       * SAME kind of gap, on the other side of the SAME feature: 0119's own
       * RLS SELECT policy grants a Path 3-approved posting to everyone,
       * "[d]eliberately independent of ... unlisted_at" (0119's own comment)
       * — but minting an unlisted link happens automatically and
       * independently of admin review, so an approved posting still carries
       * `unlisted_at` and this app-level filter kept excluding it from the
       * one surface an admin approval is supposed to reach. RLS granted
       * exactly what the "Approved for the feed" badge on Jobs Posted claims;
       * this filter took it back, silently.
       *
       * `.or()` is a group ANDed with every other filter here, so status,
       * freshness and the rest still apply to a member's own rows and to an
       * approved posting — either branch widens WHICH postings are eligible,
       * never which rules apply.
       *
       * With no membership and no Path 3 approval this is exactly
       * `unlisted_at is null`, which is the overwhelming majority of seekers
       * and postings, so the common path is unchanged.
       */
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      // The ambient 30-day floor applies (src/lib/jobs/freshness.ts) to every
      // DISCOVERY tab. It no longer applies to Saved (send-496): that tab is
      // the user's own set, built by buildSavedPostingsQuery with none of
      // these rules, and hiding a saved-but-aged-out or closed posting there
      // is what made the owner's five saved jobs vanish. `posted` narrows the
      // floor further when the reader picked a shorter window.
      .gte("posted_at", jobDateFilterSinceISO(posted));
    query = viewerOrgIds.length
      ? query.or(
          `unlisted_at.is.null,organization_id.in.(${viewerOrgIds.join(",")}),admin_review_decision.eq.approved`,
        )
      : query.or("unlisted_at.is.null,admin_review_decision.eq.approved");
    if (tab === "external") query = query.eq("source_type", "external");
    // .in() with an empty array matches NOTHING, not everything — the empty
    // case is handled by never calling it, so "no filter" stays "no filter".
    if (workTypes.length) query = query.in("work_type", workTypes);
    if (seniorities.length) query = query.in("seniority", seniorities);
    return query;
  }

  /*
   * READ A for the ranked tabs: the same discovery filters as postingsQuery above (status, the 30-day floor, unlisted / admin-approved, work type, seniority, the
   * External tab's source) over the NARROW RANK_COLUMNS, in a fixed order. The order matters: scoring and the sort are stable, so ties keep this order, and a page
   * boundary is only stable between requests if the database returns the window the same way each time.
   *
   * MUST stay filter-identical to postingsQuery's clauses; tests/jobs/feed-window-wiring.test.ts compares the two.
   */
  function rankWindowQuery(viewerOrgIds: string[]) {
    let query = supabase
      .from("job_postings")
      .select(RANK_COLUMNS)
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .gte("posted_at", jobDateFilterSinceISO(posted));
    query = viewerOrgIds.length
      ? query.or(
          `unlisted_at.is.null,organization_id.in.(${viewerOrgIds.join(",")}),admin_review_decision.eq.approved`,
        )
      : query.or("unlisted_at.is.null,admin_review_decision.eq.approved");
    if (tab === "external") query = query.eq("source_type", "external");
    if (workTypes.length) query = query.in("work_type", workTypes);
    if (seniorities.length) query = query.in("seniority", seniorities);
    return query.order("posted_at", { ascending: false }).order("id", { ascending: true });
  }

  /*
   * Recent tab's board-wide aggregate fetch — same status/freshness/
   * unlisted-org/work-type/seniority filters as postingsQuery above, minus
   * the saved-tab and external-tab branches (both dead here: this only ever
   * runs for tab === "recent"). Kept as its own function rather than a
   * parameter to postingsQuery for the same select()-literal-typing reason
   * BOARD_AGGREGATE_COLUMNS is its own constant, not a slice of FEED_COLUMNS.
   *
   * MUST stay filter-identical to postingsQuery's and paginatedRecentQuery's
   * status/freshness/unlisted/workType/seniority clauses — the three are
   * deliberately parallel, not shared, and a future filter change here needs
   * to be made in all three or the aggregate counts and the paginated page
   * will silently disagree about what's on the board. That includes the
   * `admin_review_decision.eq.approved` branch (found live 2026-09-10, see
   * postingsQuery's own comment) — a Path 3-approved posting must count here
   * too, or the board total and the paginated rows disagree about it.
   */
  function boardAggregateQuery(viewerOrgIds: string[]) {
    let query = supabase
      .from("job_postings")
      .select(BOARD_AGGREGATE_COLUMNS)
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .gte("posted_at", jobDateFilterSinceISO(posted));
    query = viewerOrgIds.length
      ? query.or(
          `unlisted_at.is.null,organization_id.in.(${viewerOrgIds.join(",")}),admin_review_decision.eq.approved`,
        )
      : query.or("unlisted_at.is.null,admin_review_decision.eq.approved");
    if (workTypes.length) query = query.in("work_type", workTypes);
    if (seniorities.length) query = query.in("seniority", seniorities);
    return query;
  }

  /*
   * Recent tab's own paginated page fetch — same FEED_COLUMNS shape as
   * postingsQuery (so nothing downstream needs to know which function
   * produced `jobsRaw`), but DB-ordered and DB-ranged, and with the country
   * filter (when the caller decided to apply one — see decideCountryFilter)
   * pushed into the query as a real `.or()` clause rather than left as an
   * in-memory `.filter()` the way every other tab still does it.
   *
   * `recentCountryOrFilter`, NOT the shared `countryOrFilter` the public
   * landing pages use — this tab is not remote-scoped the way those pages
   * are, so it needs the "OR remote" branch those pages get for free from
   * their own unconditional work_type filter. See recent-pagination.ts's own
   * header on that function for why reusing `countryOrFilter` bare here
   * would have silently dropped every remote posting whose location doesn't
   * literally name the tracked country.
   *
   * An in-memory country filter applied AFTER a DB `.range()` would silently
   * corrupt pagination — see recent-pagination.ts's own header for why —
   * which is the whole reason this exists as a separate function instead of
   * postingsQuery growing an `.order()`/`.range()` parameter.
   */
  function paginatedRecentQuery(viewerOrgIds: string[], countryFilter: TrackedCountry | undefined) {
    let query = supabase
      .from("job_postings")
      .select(FEED_COLUMNS, { count: "exact" })
      .eq("status", "open")
      .or(OPEN_UNEXPIRED_FILTER)
      .gte("posted_at", jobDateFilterSinceISO(posted));
    query = viewerOrgIds.length
      ? query.or(
          `unlisted_at.is.null,organization_id.in.(${viewerOrgIds.join(",")}),admin_review_decision.eq.approved`,
        )
      : query.or("unlisted_at.is.null,admin_review_decision.eq.approved");
    if (workTypes.length) query = query.in("work_type", workTypes);
    if (seniorities.length) query = query.in("seniority", seniorities);
    if (countryFilter) query = query.or(recentCountryOrFilter(countryFilter));
    return query
      .order("posted_at", { ascending: false })
      // Tiebreak for rows sharing a posted_at timestamp (bulk-imported
      // batches commonly do) — without it, `.range()` pages are not stable:
      // the same row could land on two different pages, or neither, across
      // requests, depending on how Postgres happens to order equal keys.
      .order("id", { ascending: true })
      .range(recentFrom, recentTo);
  }

  /*
   * The Saved tab's rows (send-496): the user's most recent applications at stage "saved" (bounded: SAVED_TAB_MAX), with the
   * snapshot taken when each was saved and the true total. A promise, so awaiting it in two places reads one response. Only
   * the Saved tab pays for it; the discovery tabs never read the snapshot column.
   */
  const savedRowsQuery = tab === "saved" ? loadSavedRows(supabase, user.id) : undefined;

  /*
   * The viewer's own organisations, for the unlisted exclusion above.
   *
   * Started here so it runs alongside the resume and applications reads rather
   * than in front of them; the postings query does then wait on it, which is
   * one indexed lookup on `organization_members_user_id_idx` — a real cost on
   * this page, accepted because the alternative is an employer losing sight of
   * their own posting. It never throws: see getViewerOrganizationIds for why
   * an error here degrades to today's public behaviour instead of taking the
   * feed down for every seeker.
   */
  const viewerOrgIds = getViewerOrganizationIds(supabase, user.id);

  /*
   * `recentPagination` rides along INSIDE `jobsQuery`'s own resolved value
   * (`{ result, recentPagination }`) rather than being written to an outer
   * `let` from inside this IIFE. That mutable-closure version tripped
   * `react-hooks/immutability` in CI ("Cannot reassign variable in async
   * function") — a real, correct catch: reassigning a binding from inside an
   * async callback is exactly the shape that produces stale/inconsistent
   * reads if this function is ever re-entered concurrently. Returning it
   * instead makes `recentPagination` a plain `const`, computed once the
   * whole fetch has resolved.
   */
  type JobsFetchResult = {
    result: Pick<Awaited<ReturnType<typeof postingsQuery>>, "data">;
    /** Read A's rows, for the ranked tabs: the whole window, narrow. */
    rankRows?: RankRow[];
    recentPagination?: {
      boardAggregateRows: BoardAggregateRow[];
      countryApplied: boolean;
      countryMatched: number;
      total: number;
      totalPages: number;
    };
  };

  const jobsQuery: Promise<JobsFetchResult> = (async () => {
    if (isPaginatedRecent) {
      const orgIds = await viewerOrgIds;
      const { data: boardRaw } = await boardAggregateQuery(orgIds);
      const boardAggregateRows = boardRaw ?? [];
      const { apply: countryApplied, matched: countryMatched } = decideCountryFilter(
        boardAggregateRows,
        country,
      );
      const result = await paginatedRecentQuery(orgIds, countryApplied ? country : undefined);
      const total = result.count ?? 0;
      return {
        result,
        recentPagination: {
          boardAggregateRows,
          countryApplied,
          countryMatched,
          total,
          totalPages: Math.max(1, Math.ceil(total / RECENT_PAGE_SIZE)),
        },
      };
    }
    if (tab === "saved") {
      const { rows: savedRows } = await savedRowsQuery!;
      const ids = savedRows.flatMap((r) => (r.job_posting_id ? [r.job_posting_id] : []));
      /*
       * Without the discovery rules (no status, freshness or unlisted filter; no viewer-org lookup, since that exists
       * only to keep an employer's own unlisted postings in the discovery feed). The user's own work-type, seniority
       * and "posted within" choices still apply. Cast to the row type postingsQuery resolves to: same FEED_COLUMNS.
       */
      const result = (await buildSavedPostingsQuery(supabase, ids, FEED_COLUMNS, {
        workTypes,
        seniorities,
        postedSince: posted ? jobDateFilterSinceISO(posted) : undefined,
      })) as unknown as Awaited<ReturnType<typeof postingsQuery>>;
      return { result };
    }
    const orgIds = await viewerOrgIds;
    if (usesRankWindow) {
      // In chunks of 1000: the API answers at most its Max rows per request, so one read of a larger window silently drops its oldest postings.
      timing.open("window_fetch_ms");
      const { data, error } = await readWindowInChunks((from, to) => rankWindowQuery(orgIds).range(from, to), { onRequest: () => timing.chunk() });
      timing.close("window_fetch_ms");
      if (error) console.error("[jobs] could not read the ranked window:", error.message);
      return { result: { data: null }, rankRows: ((data ?? []) as unknown as RankRowRaw[]).map(toRankRow) };
    }
    return { result: await postingsQuery(orgIds) };
  })();

  /*
   * STAGE 8 STEP 2 (docs/stage8-match-accuracy.md) — real full-text search,
   * server-side, via the `search_job_postings` RPC (migration 0100). This is
   * a SEPARATE round trip from `jobsQuery` above, not a replacement for it:
   * `searchIndex` below is built from the board BEFORE the search term (see
   * its own comment for why), which is exactly what `jobsQuery` fetches, so
   * that fetch still has to run even when there's a term to search for. This
   * one runs alongside it, only when `q` is set, and its ranked result
   * becomes `jobs` in place of the old in-memory `searchJobs()` substring
   * pass. `search.ts`'s `searchJobs` itself is untouched: the Saved tab still
   * searches with it.
   *
   * `null`, not `undefined`, for an unset filter, and cast `as never` to get
   * past it — same convention `fetchPromotedJobs` uses calling `promoted_jobs`
   * (src/lib/ads/promoted.ts), because the generated Functions Args type for
   * an optional array/enum parameter doesn't itself include `| null` even
   * though the SQL side defaults it to null.
   */
  /*
   * Not on Saved (send-496): the RPC returns open postings only, which would drop a saved closed role from a search of
   * the user's own set. Saved is searched in memory below, over the saved rows alone.
   */
  const searchQuery =
    q && tab !== "saved"
      ? (async () => {
          const result = await supabase.rpc("search_job_postings", {
            p_query: q,
            p_since: jobDateFilterSinceISO(posted),
            p_source_type: (tab === "external" ? "external" : null) as never,
            p_work_types: (workTypes.length ? workTypes : null) as never,
            p_seniorities: (seniorities.length ? seniorities : null) as never,
            p_ids: null as never,
          });
          // The RPC's column list has no import_feed_id: add it, or an imported posting found by search would show the in-app Apply (src/lib/jobs/import-markers.ts).
          if (result.error || !result.data) return result;
          return { ...result, data: await withImportMarkers(supabase, result.data) };
        })()
      : undefined;

  const [
    { data: baseResume, error: baseResumeError },
    { data: applications },
    jobsFetch,
    searchResult,
    promoted,
  ] = await Promise.all([
    baseResumeQuery,
    applicationsQuery,
    jobsQuery,
    searchQuery ?? Promise.resolve(null),
    /*
     * Promoted slots — Recommended only (D4). A user-intent tab (External, Saved, Recent) is not a surface Talentrah orders, so no paid card goes into it.
     * It needs only the filters and last visit's match_scores, not this render's scoring, so it is fetched WITH the window rather than after it: the ranking
     * below takes the promoted ids as an input (the reorder is part of the ranking, and a page is sliced from the reordered list).
     */
    tab === "recommended"
      ? fetchPromotedJobs(supabase, { workTypes, seniorities, limit: PROMOTED_SLOTS })
      : Promise.resolve(null),
  ]);
  timing.close("first_reads_wall_ms");
  const { data: jobsRaw } = jobsFetch.result;
  // undefined for every tab except isPaginatedRecent — see JobsFetchResult above.
  const recentPagination = jobsFetch.recentPagination;

  // Only fall back to an empty resume when there genuinely isn't one yet
  // (a real, expected state for a new user). A query error is a different
  // situation — silently scoring against an empty resume there would look
  // identical to "no resume" but actually mean something is broken (this is
  // exactly how QA audit bug #1 went unnoticed: a duplicate is_base row
  // made this query error, and match scores quietly went wrong with no
  // visible sign anything was off). The DB now also structurally prevents
  // that specific duplicate (migration 0010), but this distinction stays
  // worth keeping regardless of cause.
  const hasBaseResume = !baseResumeError && !!baseResume;
  const resume = (baseResume?.structured_content as StructuredResume | null) ?? EMPTY_RESUME;
  const applicationByJobId = new Map(
    (applications ?? []).map((a) => [a.job_posting_id, a.stage]),
  );

  // Omit, not the full row — see FEED_COLUMNS above and job-card.tsx's
  // matching JobCardProps type: this query never fetches the raw
  // `description_preview` column, only the pre-truncated value aliased as
  // `description`. `closed_at` (0102) is omitted the same way: FEED_COLUMNS
  // filters to `status = 'open'` above, so it would only ever be null here.
  // `unlisted_at` (0107) is omitted for a different reason, and the difference
  // matters: the feed does NOT exclude unlisted postings entirely — an org
  // member sees their own. The column is omitted because FEED_COLUMNS never
  // selects it and no card renders it, not because it is always null.
  type FeedJobPosting = Omit<
    Tables<"job_postings">,
    | "description_preview"
    | "search_vector"
    | "closed_at"
    | "unlisted_at"
    | "score_inputs_changed_at"
    | "superseded_by"
    | "superseded_at"
    | "closing_date_source"
    | "banner_path"
    | "admin_review_decision"
    | "admin_review_note"
    | "admin_review_requested_at"
    | "admin_reviewed_at"
    | "admin_reviewed_by"
    // 0128: not selected by FEED_COLUMNS — a claimed external posting is
    // `removed`, so it never reaches this query's `status = 'open'` filter
    // anyway, and the feed has no use for who claimed it.
    | "claimed_by_organization_id"
    | "claimed_at"
    // 0164 (Stage 8 Step 1b, ingest-time LLM enrichment): a bookkeeping
    // column for the ingest pipeline's own retry logic, not selected by
    // FEED_COLUMNS and never rendered by any card — same reasoning as the
    // other omitted columns above.
    | "llm_enrichment_attempted_at"
    // 0246: the import sync's own bookkeeping, never selected (import_feed_id IS selected: the card treats an imported posting as link-out).
    | "import_key"
    | "employer_closed_at"
    // 0277: apply_link is withheld from every API role and never selected here; the kind and host ARE (PR-E4), for the card's "Apply on company site". Type-only.
    | "apply_link"
  >;
  const matchingFilters: FeedJobPosting[] = jobsRaw ?? [];
  // Ranked tabs: the whole filtered window as narrow rows (Read A). Every other tab keeps its full rows above.
  const rankRows: RankRow[] = jobsFetch.rankRows ?? [];

  /*
   * Built from `matchingFilters` — the board before the search term — for the
   * same reason search-suggestions always was: suggestions counted against an
   * already-searched board would collapse to whatever co-occurs with the
   * partial term, so the list would look broken the moment anyone typed.
   *
   * ISPAGINATEDRECENT'S OWN EXCEPTION: `matchingFilters` there is just the
   * current PAGE (24 rows), which would make suggestions vanish and reappear
   * as someone pages through Recent. `recentPagination.boardAggregateRows` is
   * the real, unpaginated board — same rows this index has always been built
   * from for every other tab, just fetched with a lighter column list.
   */
  timing.open("index_ms");
  const suggestionStats = { distinctValues: 0 };
  const searchIndex = buildSuggestionIndex(
    recentPagination ? recentPagination.boardAggregateRows : usesRankWindow ? rankRows : matchingFilters,
    { onDistinctValues: (count) => (suggestionStats.distinctValues = count) },
  );
  timing.close("index_ms");

  /*
   * Ranked server-side results when searching, the unsearched board
   * otherwise — see the `searchQuery` comment above for why this is a
   * second fetch rather than a filter over `matchingFilters`. A failed RPC
   * degrades to an empty result rather than throwing: a broken search box
   * shouldn't take the whole feed down with it, but it is logged, not
   * silent — see this file's own `after()` block for why silent failure is
   * the one thing this codebase treats as worse than a visible one.
   */
  let jobs: Array<FeedJobPosting | RankRow>;
  /*
   * The Saved tab's non-posting cards (send-496): closed, removed and manual saved entries, rendered by SavedEntryCard,
   * and the size of the whole saved set, which is what tells "nothing saved" from "your filters hide all of it".
   */
  let savedEntries: SavedEntry[] = [];
  let savedTotal = 0;
  let savedLoaded = 0;
  // The search call returned an error: the list is empty because nothing was answered, not because nothing matches (SEARCH-FAIL-MESSAGE-1).
  let searchFailed = false;
  if (tab === "saved") {
    const { rows, total } = await savedRowsQuery!;
    savedTotal = total;
    savedLoaded = rows.length;
    // The work-type / seniority / posted filters run in the database query, so a saved row whose posting is merely
    // ABSENT from the result may just not match them; a snapshot cannot prove it does. Snapshot-only entries are shown
    // only when none of those filters is on.
    const filtersActive = workTypes.length > 0 || seniorities.length > 0 || !!posted;
    const { openPostingIds, entries } = partitionSavedSet(rows, matchingFilters, { snapshotOnly: !filtersActive });
    const open = new Set(openPostingIds);
    jobs = matchingFilters.filter((j) => open.has(j.id));
    if (q) jobs = searchJobs(jobs as never, q) as unknown as FeedJobPosting[];
    savedEntries = entries.filter((e) => entryMatchesQuery(e, q));
  } else if (q) {
    if (searchResult?.error) {
      searchFailed = true;
      console.error("[jobs] full-text search failed:", searchResult.error);
    }
    jobs = (searchResult?.data ?? []) as unknown as FeedJobPosting[];
  } else {
    jobs = usesRankWindow ? rankRows : matchingFilters;
  }

  /*
   * Country default, applied in memory for the same reason the skill facet
   * and search are (see the block above) — this feed has no pagination, so
   * the whole matching set is already in hand.
   *
   * MATCHES THE COUNTRY *OR* IS REMOTE, not country alone. Country-only
   * excluded every location-independent Moniepoint/Wave remote posting —
   * for a Nigerian seeker, measured live, that meant 78 fresh remote roles
   * dropping to 56 total shown, cutting out exactly the inventory a remote
   * worker most wants. "Jobs available to me", not "jobs physically in my
   * country", is the actual product intent here.
   *
   * THE HONEST LIMIT, worth stating precisely because it is not fixed by
   * more code: `work_type = 'remote'` does not mean open to any country.
   * Moniepoint's own remote listings usually name ONE required country per
   * role ("Remote, Spain", "Remote, Poland" — real, current examples), and
   * this dataset gives no reliable way to tell "remote, restricted to
   * Ghana" apart from "remote, open anywhere" for a source that doesn't say
   * so structurally. Showing the ambiguous ones is still better than hiding
   * real opportunities, but nothing in this feature is allowed to claim a
   * remote role is open to everyone — see the caption below the filter bar
   * and the fallback notice's wording, both deliberately silent on
   * eligibility, only ever stating what the listing itself says.
   *
   * Below COUNTRY_THIN_THRESHOLD real matches, the filter does not narrow
   * `jobs` at all: the country's own matches were never excluded (they're
   * still somewhere in the full board), and `countryFallbackNotice` below
   * carries the honest count so the page can say why an unfiltered board is
   * showing rather than silently widening or rendering a near-empty page.
   */
  /*
   * The country MENU's own counts (Part 3) — computed here, against `jobs` as
   * it stands right now: work type, seniority, posted and search already
   * applied, country not yet. "Under whatever else is applied" is the whole
   * point — a menu that counted against the unfiltered board would offer a
   * number the next screen (which keeps every OTHER filter active) would not
   * actually show, which is exactly the kind of promise this control must
   * not make. Same country-OR-remote rule the filter itself uses below, so
   * the number beside "Nigeria" always equals what clicking it produces.
   */
  /*
   * ISPAGINATEDRECENT'S OWN EXCEPTION, same reason as searchIndex above: the
   * menu counts and "all countries" total must reflect the WHOLE board, not
   * the current page — otherwise switching pages would make the country menu
   * itself look like it's changing what's on the board.
   */
  const countryCountSource: Pick<BoardAggregateRow, "location" | "external_source" | "work_type">[] =
    recentPagination ? recentPagination.boardAggregateRows : jobs;
  const countryMenuCounts: Record<TrackedCountry, number> = {
    Nigeria: 0,
    Ghana: 0,
    Kenya: 0,
    "South Africa": 0,
  };
  for (const c of TRACKED_COUNTRIES) {
    countryMenuCounts[c] = countryCountSource.filter(
      (j) => deriveCountry(j) === c || j.work_type === "remote",
    ).length;
  }
  const everyCountryCount = countryCountSource.length;

  let countryFallbackNotice: { country: TrackedCountry; matched: number } | undefined;
  if (recentPagination) {
    // The country filter was already decided (decideCountryFilter) and, if
    // applicable, pushed into paginatedRecentQuery itself — `jobs` is
    // correctly DB-filtered already, or correctly not, matching that
    // decision. Nothing here narrows `jobs` again; this only surfaces the
    // same honest fallback notice the in-memory path shows below.
    if (country && !recentPagination.countryApplied) {
      countryFallbackNotice = { country, matched: recentPagination.countryMatched };
    }
  } else if (country) {
    const countryMatches = jobs.filter((j) => deriveCountry(j) === country || j.work_type === "remote");
    if (countryMatches.length >= COUNTRY_THIN_THRESHOLD) {
      jobs = countryMatches;
    } else {
      countryFallbackNotice = { country, matched: countryMatches.length };
    }
  }

  // recentPagination's page is already DB-ordered (posted_at desc, id asc
  // tiebreak) — this in-memory sort is redundant there (and, being a stable
  // sort on posted_at alone, would preserve rather than disturb that
  // tiebreak even if it did run), so it's skipped rather than relied on to
  // be harmless.
  if (tab === "recent" && !recentPagination) {
    jobs.sort((a, b) => new Date(b.posted_at).getTime() - new Date(a.posted_at).getTime());
  }

  /*
   * SCORING IS SYNCHRONOUS AND THE PERSISTENCE IS NOT AWAITED — see the `after()` block below.
   *
   * `rankFeedWindow` (src/lib/jobs/feed-window.ts) is pure arithmetic over rows already in memory: score every row of the window, sort it (the tab's own
   * ranking, skipped when searching), move the promoted postings to the first slots, then apply the hard cap. All of it runs over the WHOLE filtered window,
   * so a posting's place, the match-score cache and Auto-Apply's reads cannot depend on which page is showing. The upsert that used to run in the same call
   * wrote rows nothing on this page reads back, so it is deferred to `after()`.
   *
   * `ranked` is the whole window. `pageRanked` is what this response draws: on a ranked tab without a search term, one page of 24 (Read B below loads its full
   * cards); everywhere else, all of it, as before.
   */
  timing.open("score_ms");
  const { ranked, promotedPresent } = rankFeedWindow(resume, jobs, {
    tab,
    hasSearchTerm: !!q,
    freshnessWindowDays: JOB_FRESHNESS_WINDOW_DAYS,
    promotedIds: (promoted ?? []).map((p) => p.jobPostingId),
    onScored: () => {
      timing.close("score_ms");
      timing.open("sort_ms");
    },
  });
  timing.close("sort_ms");
  const feedPage = isRankedPaged ? selectPage(ranked, Number(params.page ?? "1")) : null;
  const pageRanked = feedPage ? feedPage.items : ranked;

  /*
   * WHICH PROMOTED CARDS ARE SHOWN. Only ones actually on this response: a promoted job absent from the window was filtered out upstream, and one on page 2 or
   * later has already been moved to page 1, so billing an impression for a card that never rendered is the one thing this must not do.
   */
  const shownPromoted = new Set(feedPage && feedPage.page > 1 ? [] : promotedPresent);
  const visiblePromoted = promoted ? promoted.filter((p) => shownPromoted.has(p.jobPostingId)) : null;
  const promotedIds = (visiblePromoted ?? []).map((p) => p.jobPostingId);

  /*
   * Applicant counts exist only for postings people apply to INSIDE Talentrah: an imported posting is applied for on the employer's own site, so there is no honest
   * count. For the ids on this response only, through 0059's SECURITY DEFINER function (`applications` is owner-only under RLS, so a join would return this user's
   * own rows and nothing else). A failure is a null map: the card says nothing rather than failing the feed.
   */
  const loadApplicantCounts = async (shown: { job: FeedJobPosting }[]): Promise<Map<string, number> | null> => {
    const internalIds = shown
      .filter((s) => !isLinkOutPosting(s.job) && s.job.source_type === "internal" && !takesApplicationsOffPlatform(s.job))
      .map((s) => s.job.id);
    if (internalIds.length === 0) return null;
    const { data: counts, error: countsError } = await supabase.rpc("internal_applicant_counts", { p_job_ids: internalIds });
    if (countsError) {
      console.error("[jobs] applicant counts unavailable:", countsError);
      return null;
    }
    return new Map((counts ?? []).map((row) => [row.job_posting_id, Number(row.applicant_count)]));
  };
  // Every row of a non-ranked response is already a full card row; a ranked page's full rows are Read B.
  const unpagedCards = pageRanked as ScoredJob<FeedJobPosting>[];

  /*
   * INDEPENDENT ROUND TRIPS, RUN TOGETHER: the Stage 12 instrumentation (swallows its own failures), the two Auto-Apply reads and, on a ranked page, READ B.
   *
   * READ B: the full card rows for the page's ids (plus a promoted card shown, which is among them already). `in (...)` comes back in no particular order and
   * a posting that closed since Read A is simply missing: attachFullRows restores the ranked order and drops it. A non-ranked response has no Read B and loads its
   * applicant counts here, in parallel, as it always did.
   *
   * THE SCAN IS NOT ONE OF THEM: `scanAndQueue` and the score-cache write happen in `after()`, so the pending count reports the state as of the PREVIOUS feed render.
   */
  const readBIds = feedPage ? pageReadIds(pageRanked.map((s) => s.job.id), promotedIds) : [];
  timing.open("page_reads_wall_ms");
  const [{ data: autoApplySettings }, pendingQueue, readB, unpagedCounts] = await Promise.all([
    // Whether the toggle renders as on. Read here rather than taken from scanAndQueue's own copy, because the scan no longer runs on this path at all.
    supabase.from("auto_apply_settings").select("enabled").eq("user_id", user.id).maybeSingle(),
    // The same rows the /auto-apply page lists, by the same rule (open job, live score >= 80, not thin), so the banner's number can never disagree with the page it links to.
    fetchListablePending(supabase, user.id),
    feedPage && readBIds.length > 0
      ? supabase.from("job_postings").select(FEED_COLUMNS).in("id", readBIds).eq("status", "open").or(OPEN_UNEXPIRED_FILTER)
      : Promise.resolve(null),
    feedPage ? Promise.resolve(null) : loadApplicantCounts(unpagedCards),
  ]);
  if (readB?.error) console.error("[jobs] could not read the page's cards:", readB.error.message);

  const cards: ScoredJob<FeedJobPosting>[] = feedPage ? attachFullRows(pageRanked, (readB?.data ?? []) as FeedJobPosting[]) : unpagedCards;
  const applicantCounts = feedPage ? await loadApplicantCounts(cards) : unpagedCounts;
  timing.close("page_reads_wall_ms");

  const promotedSet = new Set(promotedIds);
  // job posting id -> campaign id, for the click-tracking wrapper (0128) —
  // `promotedSet` alone only says a card IS sponsored, not which campaign a
  // click on it should be attributed to.
  const promotedCampaignByJobId = new Map((visiblePromoted ?? []).map((p) => [p.jobPostingId, p.campaignId]));
  // Once per render, not once per card — every card shares the same origin.
  const origin = await getSiteOrigin();

  /*
   * Recent tab's own Prev/Next hrefs — mirrors scholarships/page.tsx's
   * buildPageHref exactly (same shape: omit a param at its default, only
   * write `page` when it's not 1). `q` is deliberately never carried:
   * isPaginatedRecent is false whenever `q` is set, so this control never
   * renders on a search result in the first place.
   */
  // One builder for both: Most Recent's links, and the ranked tabs' own Previous / Next (same filters, same shape, on the tab the reader is on).
  const buildRecentPageHref = (target: number, onTab?: string) => {
    return recentPageHref({ workTypes, seniorities, posted, country, target, tab: onTab });
  };

  /*
   * ══ EVERYTHING THIS PAGE WRITES, AFTER THE RESPONSE IS SENT ═════════════
   *
   * `after()` (next/server) runs its callback once the response has been
   * flushed, keeping the function alive to finish. All three writes below
   * used to be awaited before render, and none of their results appear on
   * the page: the reader was waiting on the database to record what they had
   * already been shown.
   *
   * ── THE ORDER IS PRESERVED, AND IT IS THE POINT ───────────────────────
   *
   * `persistMatchScores` then `scanAndQueue`, sequentially, exactly as
   * before. The scan applies Auto-Apply's threshold against `match_scores`
   * IN THE DATABASE (`.gte("score", AUTO_APPLY_MIN_SCORE)` on a table no
   * client can write, 0031) — that is the line making "conservative
   * threshold" a fact rather than a setting, and it only means anything if
   * the scores it reads are the ones this render just computed. Running the
   * two concurrently, or dropping the await between them, would let the scan
   * queue against the previous visit's scores. Deferring them TOGETHER
   * changes when they run, not what they see.
   *
   * The impression recording is independent of both, so it goes in parallel
   * with the pair rather than behind them.
   *
   * ── WHAT DEFERRING ACTUALLY COSTS ─────────────────────────────────────
   *
   * Two reads on THIS render now see the state as of the previous one: the
   * pending-queue count above, and `promoted_jobs`' score join. Both are
   * documented at their call sites. Nothing else in the codebase reads
   * `match_scores` inside a request that also writes it — checked, not
   * assumed: the other readers are `scanAndQueue` (sequenced here), the
   * `promoted_jobs` RPC, and /jobs/[id], which scores its single posting
   * itself.
   *
   * ── ERRORS ─────────────────────────────────────────────────────────────
   *
   * Each is caught. There is no response left to fail by this point, so an
   * escaping rejection would be an unhandled crash report in place of a
   * cache miss — but they are LOGGED, never silent. A scan that throws on
   * every feed load must not look identical to a scan that found nothing to
   * queue; that ambiguity is exactly what once hid Auto-Apply queueing
   * nothing while reporting itself enabled.
   */
  timing.stamp("total_ms");
  after(async () => {
    // TEMPORARY (FEED-LATENCY-1): first, and synchronous, so a later write that hangs cannot lose it.
    if (usesRankWindow) {
      timing.write(
        {
          tab,
          hasSearch: !!q,
          hasCountryFilter: !!country,
          page: feedPage?.page ?? 1,
          rowsRead: rankRows.length,
          windowSize: jobs.length,
          resumeSkillCount: resume.skills?.length ?? 0,
          cardsRendered: cards.length,
          distinctValues: suggestionStats.distinctValues,
        },
        { cards, searchIndex },
      );
    }
    await Promise.all([
      // The feed_view analytics row (FEED-PERF-2 F1). It used to be awaited on the response path with the page's reads, though nothing on this page reads it back. It writes with the service-role
      // client and the user id taken above, so it needs neither the request's cookies nor its session, and logCountryDefaultEvent catches and logs its own failures: it cannot throw here.
      logCountryDefaultEvent({ userId: user.id, eventType: "feed_view", countryState, tab }),
      (async () => {
        try {
          // The WHOLE ranked window, never the page: Auto-Apply's scan and the promoted join read these rows for every posting in it.
          await persistMatchScores(user.id, ranked);
          await scanAndQueue(user.id);
        } catch (err) {
          console.error("[jobs] deferred scoring/auto-apply scan failed:", err);
        }
      })(),
      (async () => {
        if (!visiblePromoted?.length) return;
        try {
          await recordPromotedImpressions(user.id, visiblePromoted);
        } catch (err) {
          console.error("[jobs] deferred impression recording failed:", err);
        }
      })(),
    ]);
  });

  return (
    <div className="flex flex-col gap-5">
      {/*
        Everything a reader steers by — the tabs, the Auto-Apply switch and the
        filters — stays put; only the cards move under it.

        THE PADDING. (app)/layout.tsx wraps this in `py-8`, so without
        `-mt-8 pt-8` the header would scroll up through 32px of the layout's
        padding before locking, leaving a visible gap of paper above it at
        rest and a 32px jump as it catches. Pulling the block up by exactly
        that padding and re-adding it inside means it locks flush against the
        masthead. Done here rather than by removing the layout's padding,
        which every other page under it relies on.

        `bg-paper` is not decoration either: without an opaque background the
        cards scroll THROUGH the header, which is worse than no sticky at all.
      */}
      {/*
        z-10 puts this above the scrolling cards, which is the point. It also
        put it above the cards' own menus, which were z-5 — a Report or Ask
        Farah panel opened near the top of the list rendered UNDER this header:
        present in the DOM, unclickable on screen. The e2e suite caught it as
        `locator.click: Test timeout` on a label that had resolved fine, which
        is what an obscured element looks like from Playwright.

        Fixed by raising those three menus rather than lowering this, because
        an open disclosure should sit above the chrome it opens over.

        THE ORDER, in full, because two numbers are not enough to infer it:

            masthead (app)/layout.tsx        z-20    always on top
            card menus report/farah/share    z-[15]  above this header, under the nav
            this header                      z-10    above the scrolling cards

        The menus write it in brackets. Not because the bare form is broken —
        it was reported as a typo that compiles to nothing, and a clean
        production build says otherwise:

            .z-10{z-index:10}   .z-15{z-index:15}   .z-\[15\]{z-index:15}

        Tailwind v4 generates numeric z-index utilities on demand, so `z-15`
        works even though 15 is not in the 0/10/20/30/40/50 scale and this
        project defines no --z-* token. Both forms are correct today.

        Brackets anyway, for one reason worth the two characters: the bracket
        form is an arbitrary value and cannot stop resolving, whereas the bare
        form depends on a v4 feature that a future major could narrow. Also
        note Tailwind scans raw file text — the string `z-15` in a comment is
        enough to emit the rule — so "the class exists in the CSS" is not on
        its own evidence that some element is using it.

        The menus were briefly z-30, which fixed the bug and introduced a
        smaller one: opening upward from a card near the top, they painted over
        the masthead. z-[15] clears this header without outranking the app's
        primary navigation. Anything else layered over the feed stays below 20.

        The row below is `position: fixed` now rather than sticky, which does
        NOT change any of the above: both are positioned elements at z-10 in
        the root stacking context, so the same three-layer order holds. It is
        re-asserted in the browser rather than assumed — see
        e2e/fixed-tab-row.spec.ts.

        Read "this row" as the eyebrow and the tabs only. The Auto-Apply card
        and the filter bar scroll with the page and are not part of any layer
        here; when this comment was written they were inside the pinned block
        and it did describe all three.
      */}
      <FixedFeedHeader>
        <div>
          <div className="flex items-center justify-between gap-4">
            <EyebrowLabel>Today&apos;s board</EyebrowLabel>
            {/* Said once here (and once on a job's own page) instead of on every card: what a match score counts and does not (S3-23a). */}
            <Link
              href="/how-match-scores-work"
              className="inline-flex min-h-10 items-center font-body text-[12.5px] font-semibold text-ink-soft underline underline-offset-2 hover:text-rust"
            >
              How match scores work
            </Link>
          </div>
          <div className="mt-2">
            <FeedTabs active={tab} country={chosenCountry} />
          </div>
        </div>
      </FixedFeedHeader>

      {/*
        OUTSIDE the pinned block, deliberately.

        These two used to sit inside it, which made the fixed area 529px tall —
        the tabs, the whole Auto-Apply card, the search box, the filter chips
        and the skill cloud, all held on screen while only the job cards moved
        beneath them. As a single `sticky` block that read as one unit and the
        size was easy not to notice; pinning it made it impossible to ignore.

        What belongs on screen permanently is the thing you steer by — which
        board you are looking at. The filters and the Auto-Apply switch are
        things you set and then stop looking at, so they scroll.

        `gap-5` here replaces the gap they used to get from the pinned block's
        own flex container, so the 20px rhythm between them survives the move.
      */}
      <div className="flex flex-col gap-5">
        <AutoApplyToggle
          enabled={!!autoApplySettings?.enabled}
          pendingCount={pendingQueue.length}
        />

        <FilterBar
          q={q}
          tab={tab}
          workTypes={workTypes}
          seniorities={seniorities}
          posted={posted}
          country={country}
          suggestedCountry={countrySuggestion(profile.country, chosenCountry, tab)}
          countryCounts={countryMenuCounts}
          everyCountryCount={everyCountryCount}
          searchIndex={searchIndex}
        />
        {/*
          The honest limit of "country OR remote", stated every time the
          filter is actually active — not just in the rare fallback case
          above. "Remote" on a listing is a fact about work_type, not a claim
          about who is eligible; some of these roles name a single required
          country in their own description that this filter has no reliable
          way to read. Never claims a remote role is open to everyone —
          states only what the filter itself does.
        */}
        <CountryNote country={country} />
      </div>

      {baseResumeError && (
        <p className="border-[1.5px] border-rust bg-rust-soft px-4 py-3 text-[13.5px] text-rust">
          Couldn&apos;t load your resume, so match scores below aren&apos;t
          reliable right now. Try reloading — if this keeps happening,{" "}
          <a href="/resume-builder" className="underline">
            check your Resume Builder
          </a>
          .
        </p>
      )}
      {!baseResumeError && !hasBaseResume && (
        <p className="border-[1.5px] border-line bg-card px-4 py-3 text-[13.5px] text-ink-soft">
          You don&apos;t have a resume yet, so match scores below are just a
          neutral placeholder.{" "}
          <a href="/resume-builder" className="underline">
            Add one in the Resume Builder
          </a>{" "}
          to get real ones.
        </p>
      )}

      {/*
        Stage 12's honest fallback: shown ONLY when the country filter is
        active but too thin to actually narrow the feed (see the
        countryFallbackNotice computation above) — "never produce an empty
        feed silently, show what exists and then the rest, with an honest
        line saying so" rather than a filter that quietly does nothing.
      */}
      {countryFallbackNotice && !searchFailed && (
        <p className="border-[1.5px] border-line bg-card px-4 py-3 text-[13.5px] text-ink-soft">
          {countryFallbackNotice.matched === 0
            ? `No jobs in ${countryFallbackNotice.country} or remote match these filters right now`
            : `${countryFallbackNotice.matched} job${countryFallbackNotice.matched === 1 ? "" : "s"} in ${countryFallbackNotice.country} or remote match${countryFallbackNotice.matched === 1 ? "es" : ""} these filters`}{" "}
          — showing roles from elsewhere below.
        </p>
      )}

      {cards.length === 0 && savedEntries.length === 0 ? (
        <p className="py-12 text-center text-[14.5px] text-ink-soft">
          {tab === "saved"
            ? savedEmptyState({ savedTotal, shown: 0 }) === "filtered"
              ? "None of your saved jobs match these filters — try clearing them."
              : "No saved jobs yet — tap the heart icon on a job to save it here."
            : searchFailed
              ? "Search didn't finish. Please try again."
              : "No jobs match these filters right now — try clearing them."}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {cards.map(({ job, score, explanation }) => (
            <JobCard
              key={job.id}
              job={job}
              score={score}
              isSaved={applicationByJobId.get(job.id) === "saved"}
              applicationStage={applicationByJobId.get(job.id) ?? null}
              isSponsored={promotedSet.has(job.id)}
              campaignId={promotedCampaignByJobId.get(job.id) ?? null}
              explanation={explanation}
            origin={origin}
            countryState={countryState}
            hasBaseResume={hasBaseResume}
            /*
              null vs 0 is the distinction the card renders. A posting with no
              row in the map has had nobody apply — that is 0, not unknown.
              Unknown is the whole map being null (the lookup failed) or the
              posting being external.
            */
            applicantCount={
              job.source_type === "internal" && !takesApplicationsOffPlatform(job) && applicantCounts
                ? (applicantCounts.get(job.id) ?? 0)
                : null
            }
            />
          ))}
          {/* Saved only: closed, removed and manual entries, after the open postings (send-496). */}
          {savedEntries.map((entry) => (
            <SavedEntryCard key={entry.applicationId} entry={entry} />
          ))}
          {tab === "saved" && savedCapNotice({ total: savedTotal, loaded: savedLoaded }) && (
            <p className="text-[13px] text-ink-soft">
              {savedCapNotice({ total: savedTotal, loaded: savedLoaded })}{" "}
              <Link href="/tracker?stage=saved" className="font-semibold underline underline-offset-2 hover:text-rust">
                See them all in your tracker
              </Link>
              .
            </p>
          )}
        </div>
      )}

      {feedPage && feedPage.totalPages > 1 && (
        <div className="flex items-center justify-between border-t border-line pt-3 text-[13px]">
          <span className="text-ink-soft">
            Page {feedPage.page} of {feedPage.totalPages} · {feedPage.total} job
            {feedPage.total === 1 ? "" : "s"}
          </span>
          <div className="flex items-center gap-4">
            {feedPage.page > 1 && (
              <a
                href={buildRecentPageHref(feedPage.page - 1, tab)}
                className="font-semibold underline underline-offset-2 hover:text-rust"
              >
                Previous
              </a>
            )}
            {feedPage.page < feedPage.totalPages && (
              <a
                href={buildRecentPageHref(feedPage.page + 1, tab)}
                className="font-semibold underline underline-offset-2 hover:text-rust"
              >
                Next {FEED_PAGE_SIZE} jobs
              </a>
            )}
          </div>
        </div>
      )}

      {recentPagination && recentPagination.totalPages > 1 && (
        <div className="flex items-center justify-between border-t border-line pt-3 text-[13px]">
          <span className="text-ink-soft">
            Page {page} of {recentPagination.totalPages} · {recentPagination.total} job
            {recentPagination.total === 1 ? "" : "s"}
          </span>
          <div className="flex items-center gap-4">
            {page > 1 && (
              <a
                href={buildRecentPageHref(page - 1)}
                className="font-semibold underline underline-offset-2 hover:text-rust"
              >
                Previous
              </a>
            )}
            {page < recentPagination.totalPages && (
              <a
                href={buildRecentPageHref(page + 1)}
                className="font-semibold underline underline-offset-2 hover:text-rust"
              >
                Next
              </a>
            )}
          </div>
        </div>
      )}

      {/*
        Same nullable-first_name trap as the onboarding headline: this
        rendered "— profile: ." for any user without a name. The whole
        clause is only meaningful when there IS a name, so it's dropped
        rather than left dangling.
      */}
      <p className="text-[12px] italic text-ink-soft">
        Match scores are calculated against your saved resume
        {hasVisibleName(profile.first_name) ? ` — profile: ${visibleName(profile.first_name)}` : ""}.
      </p>
    </div>
  );
}
