import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { revalidateEmbedForOrganizations } from "@/lib/embed/revalidate";
import { IN_LIST_BATCH_SIZE } from "@/lib/supabase/in-list";

/**
 * Close internal postings whose employer-set expiry has passed.
 *
 * ── WHY THIS EXISTS NOW, WHEN 0053 DELIBERATELY LEFT THE COLUMN INERT ─────
 *
 * 0053 added `expires_at` and read it from nowhere, on purpose, and said so:
 * "until something reads it, this column affects nothing. A row with
 * `expires_at` in the past stays `open` and stays in the feed. That is
 * expected, not a bug to be found later." It reserved the close-on-expiry
 * rule as a decision to be made on its own rather than smuggled in.
 *
 * This is that decision, made explicitly. What forced it is that the employer
 * job form now OFFERS an expiry. That changes what the column means: it used
 * to hold a fact an ingest source stated, and it now also holds a commitment
 * the product made to an employer who chose "Expires in 30 days". Leaving it
 * inert was honest while nothing populated it from the UI; leaving it inert
 * once a human can set it would mean the product shows a control that does
 * nothing, which is worse than not offering the control at all.
 *
 * ── WHY `internal` ONLY ───────────────────────────────────────────────────
 *
 * 0053's stated objection was a real one: "an expiry date the employer forgot
 * to extend silently removing a job the board is still advertising." That
 * failure needs two authorities disagreeing about the same row — and it can
 * only happen for EXTERNAL postings, where the board is the authority and
 * `last_checked_at` is the evidence. For an internal posting there is no
 * board: the employer typed the posting and typed the date, so their stated
 * expiry IS the source of truth and nothing else claims that row.
 *
 * So this does not overrule 0053 — it takes the exact case 0053 was worried
 * about and leaves it alone. External postings keep closing only when their
 * source stops serving them, unchanged.
 *
 * THIS REMAINS TRUE NOW THAT `expires_at` IS POPULATED FOR EXTERNAL ROWS TOO.
 * A schema.org source's `validThrough`, when it states one, is written to
 * this same column (src/lib/jobs/ingest.ts's row mapper) so it can reach the
 * JSON-LD builder and any page state that wants it — src/lib/seo/job-posting
 * -jsonld.ts already emits it as `validThrough` markup. That is a read of
 * the column, not a second writer of the close decision: this function's
 * `.eq("source_type", "internal")` is unchanged, so an external row's
 * `expires_at` is never consulted here, however far in the past it is. Its
 * closure stays exactly what it always was — presence-driven, decided by
 * `ingestAllSources`' freshness sweep noticing the source stopped serving it,
 * never by a date on the row.
 *
 * SINCE EXPIRED-AT-READ (owner decision, 28 Dec 2026) EVERY JOB PAST ITS DATE CLOSES. This function is still internal-only; external rows are closed by date in
 * `closeStaleExternalPostings` below: a MANUAL import (`external_source` starting "manual-", see MANUAL_IMPORT_SOURCE_PREFIX), which has no source to go silent and so is
 * also skipped by the 72-hour rule, and any other external row whose source-stated date has passed, even while the source still lists it. Ingest does not reopen it.
 *

 * ── WHY CLOSE THE ROW RATHER THAN FILTER AT READ TIME ─────────────────────
 *
 * Because `status` is a gate every surface already honours — the feed query,
 * the detail page, the sitemap, the JSON-LD builder, matching. Adding
 * "…and not expired" to each of those is N places to get right and N+1 places
 * to forget when the next surface is written, which is precisely the class of
 * miss this repo keeps finding. One writer, one column, and every existing
 * reader is correct for free.
 */
export type ExpirySweepResult = {
  closed: number;
  ids: string[];
};

export async function closeExpiredInternalPostings(
  now: Date = new Date(),
): Promise<ExpirySweepResult> {
  const supabase = createServiceRoleClient();

  const { data, error } = await supabase
    .from("job_postings")
    // `closed_at` (0102) is stamped here, not left to a trigger, for the same
    // reason `status` itself is written explicitly: this is one of five
    // places in the codebase that can land a row on 'closed', and the 30-day
    // deletion job (posting-deletion.ts) reads this column to know when that
    // happened. See 0102's own header for why last_checked_at and expires_at
    // both mean the wrong thing for that job.
    .update({ status: "closed", closed_at: now.toISOString() })
    .eq("source_type", "internal")
    // An imported posting has no Talentrah expiry: it closes through its feed (removal on the employer's page, the grace period, the employer or an operator), never by this sweep.
    .is("import_feed_id", null)
    .eq("status", "open")
    /*
     * `.lt` alone would be wrong: in PostgREST a comparison against NULL is
     * NULL, not false, so this reads as "has an expiry AND it has passed".
     * The explicit not-null is belt and braces — it makes the intent legible
     * and survives someone rewriting the comparison.
     */
    .not("expires_at", "is", null)
    .lt("expires_at", now.toISOString())
    .select("id, organization_id");

  // A rejected update RESOLVES with an error rather than throwing — the
  // failure mode that let ten cleanup sites report success for weeks.
  if (error) throw error;

  const ids = (data ?? []).map((row) => row.id);
  // The sweep closes postings with no employer in the loop, so the employer widget's cached page for each affected organisation is purged here (each distinct organisation once).
  revalidateEmbedForOrganizations((data ?? []).map((row) => row.organization_id));
  return { closed: ids.length, ids };
}

/**
 * How long an external posting may go un-reconfirmed before this closes it,
 * independent of whether its source is still configured at all.
 *
 * ── WHY THIS EXISTS ALONGSIDE THE PRESENCE-DRIVEN SWEEP, NOT INSTEAD OF IT ──
 *
 * `ingestAllSources`' own freshness sweep (src/lib/jobs/ingest.ts) already
 * closes a posting the moment its source affirmatively stops listing it —
 * that stays the PRIMARY mechanism and is unchanged by this. But it only ever
 * runs for an `external_source` key that is STILL in `JOB_SOURCES` today: a
 * board removed from the config (a company shuts down, a source gets
 * disqualified, a token goes stale) leaves its old rows with nothing left to
 * re-visit them, `open` forever. The same gap opens more quietly whenever a
 * source's fetch keeps tripping the empty-fetch guard — every run that
 * returns zero postings while some are still `open` deliberately SKIPS
 * closure (an empty response is not evidence, see ingest.ts), so a source
 * that stays broken for days never gets a chance to close anything either.
 *
 * `last_checked_at` is the backstop for both, because it is written
 * unconditionally by every successful upsert (ingest.ts's row mapper) and by
 * nothing else — an external row's `last_checked_at` ages exactly when
 * nothing has re-confirmed it, for whatever reason. This closes on THAT
 * silence directly, rather than trying to enumerate every way a source can
 * stop being re-visited.
 *
 * ── WHY 72 HOURS, GIVEN THE INGEST CRON NOW RUNS EVERY 3 HOURS ──────────────
 *
 * At a healthy 3-hourly cadence (.github/workflows/ingest-jobs-3hourly.yml,
 * with the daily Vercel cron as backstop), anything still genuinely live gets
 * `last_checked_at` bumped roughly 8 times a day. 72 hours is 24 MISSED
 * cycles at that cadence — comfortably past "a run or two glitched" and into
 * "this posting has had no evidence behind it for three full days," which is
 * the same bar `freshness-note.ts`'s WARNING already uses for its own
 * evidence window, just shorter here because the cadence this closure backs
 * up is shorter than the daily one that note was written against.
 *
 * ── WHY THIS NEVER WRITES `expires_at` ───────────────────────────────────
 *
 * `expires_at` on an external row is a fact a SOURCE stated (`validThrough`)
 * — see ingest.ts and job-posting-jsonld.ts — and the 72-hour closure fires
 * whether or not one exists. Writing a value into it here would be inventing a
 * `validThrough` no source ever published, exactly what the omit-don't-guess
 * rule forbids. This sweep changes `status` only.
 *
 * ── WHY `internal` STAYS OUT, THE SAME LINE 0053/THIS FILE ALREADY DRAWS ───
 *
 * An internal posting has no external source to go silent — the employer's
 * own row is never "unconfirmed," there is nothing to re-check it against.
 * `last_checked_at` is set once at insert/update by the employer's own write
 * and is never touched again, so ageing it would eventually close every
 * internal posting on the board for a reason that has nothing to do with
 * whether the role is still open.
 */
export const EXTERNAL_STALE_AFTER_HOURS = 72;

/**
 * An `external_source` starting with this is a MANUAL import (for example the jobs-sheet import, `manual-sheet-2026-11-02`): rows loaded once from a sheet, not fetched from a
 * source, so nothing ever re-confirms them and `last_checked_at` is the insert time for good. The 72-hour rule would close every one of them three days after the import, so it skips
 * them (a NULL source is NOT manual and still counts), and they close on their OWN `expires_at` instead (below). This is the one place an external row's expires_at decides closure,
 * and only because for these rows there is no board that could disagree with it.
 */
export const MANUAL_IMPORT_SOURCE_PREFIX = "manual-";

/** Which of the sweep's updates a failure belongs to: the 72-hour rule, a manual import past its own expiry, or any other external row past the date its source stated. */
export type StaleSweepUpdate = "stale-72h" | "manual-expired" | "source-expired";

export type StaleSweepResult = ExpirySweepResult & {
  /** Present only when some closed under "source-expired": how many of `closed` those are. */
  pastDateClosed?: number;
  /** Present only when an update failed. `closedBefore` is how many that update had closed when it failed; they stay closed. */
  failures?: Array<{ update: StaleSweepUpdate; closedBefore: number; message: string }>;
  /** Present only when the time budget stopped the sweep with rows still eligible. */
  stoppedEarly?: true;
  /** With `stoppedEarly`: how many rows are still eligible, or absent if they could not be counted. */
  remaining?: number;
};

type Read = PromiseLike<{ data: Array<{ id: string }> | null; error: { message: string } | null }>;

/**
 * One rule's close, in batches. One UPDATE over thousands of rows cannot finish inside the API's statement timeout, and a cancelled statement rolls everything back, so
 * an unbatched backlog never clears. Read up to one batch of ids in id order, close them, move past the last id, repeat until a read finds nothing.
 *
 * The cursor is the id, not "whatever still matches": a row that changed after it was read is skipped by the update's own predicate and is not read again, so this cannot
 * spin. The loop ends on an EMPTY read, never on a short one, because the API's row limit can be lower than what was asked for. A failed statement ends this rule's loop.
 * `shouldStop` is asked only after a batch, so each run of each rule closes at least one batch.
 */
async function closeInBatches(
  readIds: (afterId: string | null) => Read,
  closeIds: (ids: string[]) => Read,
  shouldStop: () => boolean,
): Promise<{ ids: string[]; stoppedEarly: boolean; error?: string }> {
  const ids: string[] = [];
  let afterId: string | null = null;
  try {
    for (;;) {
      const page = await readIds(afterId);
      if (page.error) return { ids, stoppedEarly: false, error: page.error.message };
      const batch = (page.data ?? []).map((row) => row.id);
      if (batch.length === 0) return { ids, stoppedEarly: false };

      const closed = await closeIds(batch);
      if (closed.error) return { ids, stoppedEarly: false, error: closed.error.message };
      ids.push(...(closed.data ?? []).map((row) => row.id));

      afterId = batch[batch.length - 1];
      if (shouldStop()) return { ids, stoppedEarly: true };
    }
  } catch (err) {
    // A rejected call resolves with `error`; this is for anything that throws instead, so one rule can never stop the other.
    return { ids, stoppedEarly: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function closeStaleExternalPostings(
  now: Date = new Date(),
  { shouldStop = () => false }: { shouldStop?: () => boolean } = {},
): Promise<StaleSweepResult> {
  const supabase = createServiceRoleClient();
  const cutoff = new Date(now.getTime() - EXTERNAL_STALE_AFTER_HOURS * 60 * 60 * 1000);
  // See closeExpiredInternalPostings above for why closed_at (0102) is stamped explicitly here too, rather than assuming last_checked_at can stand in for it — for this
  // function it can't, since it deliberately never touches last_checked_at. Every batch of one run carries the same closed_at, so a run's closes can be listed by it.
  const close = { status: "closed" as const, closed_at: now.toISOString() };

  // Manual imports are skipped by the 72-hour rule, but a NULL source is not manual: `external_source NOT LIKE 'manual-%'` alone is NULL (not true) for a NULL source and
  // would silently skip every external row that has no source key, so the NULL case is spelled out. PostgREST reads `*` as the LIKE wildcard.
  const notManual = `external_source.is.null,external_source.not.like.${MANUAL_IMPORT_SOURCE_PREFIX}*`;
  // The manual rule: an open manual import past its own expires_at closes (status and closed_at only; expires_at is the importer's statement and is never written here).
  // A NULL or future expires_at compares false and stays open.
  const manualKey = `${MANUAL_IMPORT_SOURCE_PREFIX}%`;
  // Every other external row past its source's date (`lte`: the exact instant is already closed, the same rule as posting-open.ts). A NULL date compares false.

  const rules = [
    {
      update: "stale-72h" as const,
      // Each rule's predicate is written out in full for the read, the update and the count: the update never trusts the id list alone.
      read: (afterId: string | null) => {
        const query = supabase
          .from("job_postings")
          .select("id")
          .eq("source_type", "external")
          .eq("status", "open")
          .lt("last_checked_at", cutoff.toISOString())
          .or(notManual)
          .order("id", { ascending: true })
          .limit(IN_LIST_BATCH_SIZE);
        return afterId === null ? query : query.gt("id", afterId);
      },
      close: (ids: string[]) =>
        supabase
          .from("job_postings")
          .update(close)
          .eq("source_type", "external")
          .eq("status", "open")
          .lt("last_checked_at", cutoff.toISOString())
          .or(notManual)
          .in("id", ids)
          .select("id"),
      count: () =>
        supabase
          .from("job_postings")
          .select("id", { count: "exact", head: true })
          .eq("source_type", "external")
          .eq("status", "open")
          .lt("last_checked_at", cutoff.toISOString())
          .or(notManual),
    },
    {
      update: "manual-expired" as const,
      read: (afterId: string | null) => {
        const query = supabase
          .from("job_postings")
          .select("id")
          .eq("source_type", "external")
          .eq("status", "open")
          .like("external_source", manualKey)
          .lt("expires_at", now.toISOString())
          .order("id", { ascending: true })
          .limit(IN_LIST_BATCH_SIZE);
        return afterId === null ? query : query.gt("id", afterId);
      },
      close: (ids: string[]) =>
        supabase
          .from("job_postings")
          .update(close)
          .eq("source_type", "external")
          .eq("status", "open")
          .like("external_source", manualKey)
          .lt("expires_at", now.toISOString())
          .in("id", ids)
          .select("id"),
      count: () =>
        supabase
          .from("job_postings")
          .select("id", { count: "exact", head: true })
          .eq("source_type", "external")
          .eq("status", "open")
          .like("external_source", manualKey)
          .lt("expires_at", now.toISOString()),
    },
    {
      update: "source-expired" as const,
      read: (afterId: string | null) => {
        const query = supabase
          .from("job_postings")
          .select("id")
          .eq("source_type", "external")
          .eq("status", "open")
          .or(notManual)
          .lte("expires_at", now.toISOString())
          .order("id", { ascending: true })
          .limit(IN_LIST_BATCH_SIZE);
        return afterId === null ? query : query.gt("id", afterId);
      },
      close: (ids: string[]) =>
        supabase
          .from("job_postings")
          .update(close)
          .eq("source_type", "external")
          .eq("status", "open")
          .or(notManual)
          .lte("expires_at", now.toISOString())
          .in("id", ids)
          .select("id"),
      count: () =>
        supabase
          .from("job_postings")
          .select("id", { count: "exact", head: true })
          .eq("source_type", "external")
          .eq("status", "open")
          .or(notManual)
          .lte("expires_at", now.toISOString()),
    },
  ];

  const ids: string[] = [];
  const failures: NonNullable<StaleSweepResult["failures"]> = [];
  const stopped: Array<(typeof rules)[number]> = [];
  let pastDateClosed = 0;

  for (const rule of rules) {
    const run = await closeInBatches(rule.read, rule.close, shouldStop);
    ids.push(...run.ids);
    if (rule.update === "source-expired") pastDateClosed = run.ids.length;
    if (run.error !== undefined) failures.push({ update: rule.update, closedBefore: run.ids.length, message: run.error });
    if (run.stoppedEarly) stopped.push(rule);
  }

  const result: StaleSweepResult = { closed: ids.length, ids };
  if (failures.length > 0) result.failures = failures;
  if (pastDateClosed > 0) result.pastDateClosed = pastDateClosed;

  // The budget can run out on what turns out to be the last batch, so ask what is actually left before saying it stopped early.
  if (stopped.length > 0) {
    let remaining: number | undefined = 0;
    for (const rule of stopped) {
      const { count, error } = await rule.count();
      remaining = error || count === null || remaining === undefined ? undefined : remaining + count;
    }
    if (remaining !== 0) {
      result.stoppedEarly = true;
      if (remaining !== undefined) result.remaining = remaining;
    }
  }
  return result;
}
