import type { Enums } from "@/lib/supabase/types";
import { effectiveStatus, type PostingDates } from "./posting-open";

/**
 * The job detail page's one-line status callout, extracted to a pure
 * function (send-447) so it's directly testable without rendering the page —
 * the same reason `getJobShareVisibility` (src/lib/employer/job-visibility.ts)
 * is a pure function rather than inline JSX.
 *
 * `null` means "say nothing" — the open case, which needs no callout at all.
 *
 * `draft` gets its own copy rather than reusing "no longer open": that
 * phrase reads as "used to be live, now isn't," which is false for a
 * posting an org member is previewing through their own RLS access before
 * it has ever been published. `closed`/`removed` keep the existing copy
 * unchanged — this send does not touch either.
 */
export function jobPostingStatusMessage(status: Enums<"job_status">): string | null {
  if (status === "open") return null;
  if (status === "draft") return "This posting hasn't been published yet.";
  return "This posting is no longer open.";
}

/**
 * False once a posting is closed, removed or past its closing date (posting-open.ts): no screen then offers a way to apply (the company's link, email, in-app Apply, "Mark as applied") and the
 * apply actions refuse it. Draft and open-in-date are not affected. A removed posting is hidden from seekers by row level security, so "no row at all" must be treated the same way by the caller.
 */
export function acceptsApplications(posting: PostingDates, now?: number): boolean {
  const status = effectiveStatus(posting, now);
  return status !== "closed" && status !== "removed";
}
