import type { Enums } from "@/lib/supabase/types";

/**
 * A JOB PAST ITS CLOSING DATE IS CLOSED AT ONCE (EXPIRED-AT-READ, owner decision 28 Dec 2026).
 *
 * The sweep (expiry.ts) is still what really closes a posting, and it runs every few hours, so between the date passing and the sweep a row still says `open`. Screens and actions ask here instead of
 * reading `status` alone. Nothing is written when a job is read: `closed_at`, and with it when the row is deleted, stay the sweep's.
 *
 * THE RULE: open means `status = 'open'` AND (`expires_at` IS NULL OR `expires_at` > now). The exact instant of the date is already closed; no date never passes. Draft, closed and removed are
 * what they always were, whatever their date says.
 *
 * Every function takes the row with `expires_at` REQUIRED on purpose: a read that did not select the column does not compile, instead of quietly reading every posting as open.
 */
export interface PostingDates {
  status: Enums<"job_status">;
  expires_at: string | null;
}

export function isPastClosingDate(expiresAt: string | null, now: number = Date.now()): boolean {
  if (!expiresAt) return false;
  const at = Date.parse(expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** The posting's status as it reads right now: an `open` posting past its date reads `closed`. */
export function effectiveStatus(posting: PostingDates, now: number = Date.now()): Enums<"job_status"> {
  return posting.status === "open" && isPastClosingDate(posting.expires_at, now) ? "closed" : posting.status;
}

export function isOpen(posting: PostingDates, now: number = Date.now()): boolean {
  return effectiveStatus(posting, now) === "open";
}

/** The same date rule as a query filter, for `.or()` after `.eq("status", "open")`. `now` is read by the database, so it is the database's clock. */
export const OPEN_UNEXPIRED_FILTER = "expires_at.is.null,expires_at.gt.now";
