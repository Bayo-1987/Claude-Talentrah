/**
 * Where the feedback card may stand (FEEDBACK-WIDGET-1). Client-safe and pure: no window, no storage, no request.
 *
 * It stays away from anything where a corner card could get in the way of something that matters: signing in, paying and payment returns, forms being filled in, settings
 * and account deletion, the admin area, and marketing and legal pages. Marketing and auth pages have no signed-in shell, so the card is never mounted there anyway; they
 * are listed so that moving a page into a shell does not quietly bring the card with it. A job's own page is allowed (FEEDBACK-CARD-3); what the card may do there by
 * itself is placement.ts's job.
 */

/** Exact paths. */
const DENIED_PATHS: readonly string[] = [
  "/",
  "/about",
  "/contact",
  "/login",
  "/signup",
  "/signup/check-email",
  "/forgot-password",
  "/forgot-password/check-email",
  "/reset-password",
  "/onboarding",
  "/welcome/country",
  "/dashboard",
  "/unsubscribe",
  "/feedback",
  "/mentorship/book/callback",
  "/employer/campaigns/topup-callback",
  "/employer/talent-directory/callback",
  // forms
  "/resume-builder/new",
  "/resume-builder/edit",
  "/tailor",
  "/mentorship/apply",
  "/talent-directory/verify",
  "/employer/onboarding",
  "/employer/claim",
  "/employer/profile",
  "/employer/jobs/new",
  "/employer/campaigns/new",
];

/** Paths with an id in them, and whole areas. */
const DENIED_PATTERNS: readonly RegExp[] = [
  /^\/admin(\/|$)/,
  /^\/billing(\/|$)/,
  /^\/settings(\/|$)/,
  /^\/legal(\/|$)/,
  /^\/extend-posting\//,
  /^\/interviews\//,
  /^\/employer\/jobs\/[^/]+\/(edit|delete)$/,
  /^\/employer\/jobs\/[^/]+\/applicants\/[^/]+\/(message|schedule)$/,
];

/** The path without a query or fragment, percent-decoded once (as written if it will not decode), without trailing slashes; "/" stays "/". */
function comparable(pathname: string): string {
  let path = pathname.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // malformed percent sequence: judged as written
  }
  return path.replace(/\/+$/, "") || "/";
}

/** The signed-in job listings themselves, not the pages under them. */
export function isJobListPath(pathname: string | null | undefined): boolean {
  return Boolean(pathname) && comparable(pathname!) === "/jobs";
}

/** A job's own page, not the listings that sit beside it (/jobs, /jobs/remote, /jobs/in/<city>, /jobs/remote/<country>). */
const JOB_DETAIL = /^\/jobs\/(?!remote$|in$)[^/]+$/;

export function isJobDetailPath(pathname: string | null | undefined): boolean {
  return Boolean(pathname) && JOB_DETAIL.test(comparable(pathname!));
}

/** Whether the card may appear on this path. An unknown path is refused: a card that cannot tell where it is stays away. */
export function feedbackCardAllowedFor(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = comparable(pathname);
  return !DENIED_PATHS.includes(path) && !DENIED_PATTERNS.some((p) => p.test(path));
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The page as stored with an answer: a local path only, with no query and no record ids (an applicant's or an application's id is not the card's to keep). */
export function routeForStorage(pathname: string): string {
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return "/";
  return pathname.split(/[?#]/)[0].replace(UUID, "[id]").slice(0, 200) || "/";
}
