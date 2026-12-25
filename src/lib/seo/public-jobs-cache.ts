import "server-only";
import { unstable_cache } from "next/cache";
import { createPublicReadClient } from "@/lib/supabase/public-read";
import { liveJobLandingLinks, type LandingLinkWithCount } from "./landing-page-links";
import { loadOpenJobsPreview, type OpenJobsPreviewResult } from "./landing-page-data";

/**
 * PUBLIC-JOBS-CACHE: the two anonymous reads behind signed-out /jobs (and the job page's "explore more" links), shared across requests for 10 minutes.
 * Signed-out traffic and crawlers were running them on every request, and they were timing out.
 *
 * ONLY PUBLIC DATA CAN ENTER. Both read through the anon client, which carries no cookie and no session, so there is nothing per person in an entry.
 * Do not pass a request-scoped client in here.
 *
 * WHO STAYS LIVE: /jobs/remote, /jobs/remote/[country], /jobs/in/[city], the scholarship pages and the sitemap. They decide between a page and a 404 on the
 * count, so they call the loaders directly.
 */
export const PUBLIC_JOBS_CACHE_SECONDS = 600;

/**
 * How long a read is held. The environment variable PUBLIC_JOBS_CACHE_SECONDS can only SHORTEN it: a whole number from 1 to 600 is used, anything else (and
 * unset) is 600. It exists for CI's browser job, which sets 1 so that a spec which inserts a posting sees it on the page.
 */
export function publicJobsCacheSeconds(): number {
  const raw = process.env.PUBLIC_JOBS_CACHE_SECONDS ?? "";
  const seconds = /^[1-9][0-9]{0,2}$/.test(raw) ? Number(raw) : PUBLIC_JOBS_CACHE_SECONDS;
  return Math.min(seconds, PUBLIC_JOBS_CACHE_SECONDS);
}

/**
 * `unstable_cache`, plus a hard age limit.
 *
 * On its own, `unstable_cache` hands an expired entry to the request that finds it and refreshes it behind that request, keeping the old one if the refresh
 * fails. So its `revalidate` is not a limit on age: the first visitor after a quiet night would be shown last night's listings, closed ones included, and
 * a failing database would leave them up. Each entry therefore records when it was read, and one older than 10 minutes is never returned: the request
 * reads live instead, and a failure reaches the caller like any other (no links, or no preview). "10 minutes" is publicJobsCacheSeconds(), for both limits.
 *
 * `inFlight` is not a cache. It lets that live read and Next's background refresh, which start together, be ONE query. A failed read is never stored.
 */
function sharedForTenMinutes<A extends unknown[], T>(name: string, read: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  const inFlight = new Map<string, Promise<{ readAt: number; value: T }>>();
  const stamped = (...args: A) => {
    const key = JSON.stringify(args);
    let pending = inFlight.get(key);
    if (!pending) {
      pending = read(...args)
        .then((value) => ({ readAt: Date.now(), value }))
        .finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    return pending;
  };
  return async (...args) => {
    // Built per call, so that nothing touches `next/cache` when this module is only imported.
    const seconds = publicJobsCacheSeconds();
    let entry = await unstable_cache(stamped, ["public-jobs", name], { revalidate: seconds })(...args);
    if (Date.now() - entry.readAt > seconds * 1000) entry = await stamped(...args);
    return entry.value;
  };
}

/**
 * Every live job category with its count. The 30-day floor is taken inside the loader, not passed in: as an argument it would be part of the key and every
 * request would be a new one.
 */
export const cachedJobLandingLinks: () => Promise<LandingLinkWithCount[]> = sharedForTenMinutes("landing-links", () =>
  liveJobLandingLinks(createPublicReadClient()),
);

/** The signed-out /jobs preview rows and their total. */
export const cachedOpenJobsPreview: (limit?: number) => Promise<OpenJobsPreviewResult> = sharedForTenMinutes("open-preview", (limit?: number) =>
  loadOpenJobsPreview(createPublicReadClient(), limit),
);
