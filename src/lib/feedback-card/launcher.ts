/**
 * Whether the small floating "Feedback" button may be drawn here (FEEDBACK-WIDGET-1 item 3). Fewer places than the card: on the job listings the button sat over job cards'
 * own buttons, so it stays off /jobs and everything under it, while the card still opens by itself there (routes.ts). Client-safe and pure.
 */
import { feedbackCardAllowedFor } from "./routes";

/** /jobs itself and anything under it, however a query or fragment is written; not /jobseekers or /employer/jobs. */
const JOB_LISTINGS = /^\/jobs([/?#]|$)/;

export function feedbackButtonAllowedFor(pathname: string | null | undefined): boolean {
  return feedbackCardAllowedFor(pathname) && !JOB_LISTINGS.test(pathname!);
}
