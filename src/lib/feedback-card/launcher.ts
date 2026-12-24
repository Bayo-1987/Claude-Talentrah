/**
 * Whether the small floating "Feedback" button may be drawn here (FEEDBACK-WIDGET-1 item 3). Fewer places than the card: on the job listings the button sat over job cards'
 * own buttons, so it stays off /jobs and the listing pages under it, while the card still opens by itself there. A job's own page is not a listing and has the button
 * (FEEDBACK-CARD-3): on a phone it is the only way to the card there. Client-safe and pure.
 */
import { feedbackCardAllowedFor, isJobDetailPath } from "./routes";

/** /jobs itself and anything under it, however a query or fragment is written; not /jobseekers or /employer/jobs. */
const UNDER_JOBS = /^\/jobs([/?#]|$)/;

export function feedbackButtonAllowedFor(pathname: string | null | undefined): boolean {
  return feedbackCardAllowedFor(pathname) && (!UNDER_JOBS.test(pathname!) || isJobDetailPath(pathname));
}
