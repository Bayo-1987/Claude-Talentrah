import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { JOB_SOURCES } from "@/lib/jobs/sources.config";
import { externalSourceKey } from "@/lib/jobs/types";
import { MAX_INDETERMINATE_RENEWAL_ATTEMPTS } from "@/lib/billing/renewals";
import { RATE_LIMITS } from "@/lib/api/rate-limit";
import { isOpen } from "@/lib/jobs/posting-open";

/**
 * Operational visibility. READ ONLY — every function here is a SELECT.
 *
 * Nothing in this module writes, and nothing needed a new grant: the service
 * role already reads all of it. That was checked rather than assumed, and it
 * is the reason M5 ships without a migration.
 *
 * WHY THIS SCREEN EXISTS. CLAUDE.md names the risk it covers, in its own
 * words: "the daily cron is now load-bearing for recovery — retrying is the
 * only mechanism, there is no dunning queue and no alert, so a cron that
 * silently stops firing means these Passes never resolve". A Pass sitting in
 * `pending_renewal_reference` is a charge of UNKNOWN outcome against a real
 * card. Until now nothing surfaced one.
 */

export { MAX_INDETERMINATE_RENEWAL_ATTEMPTS };

/* ------------------------------------------------------------------ *
 * Pass renewals in an indeterminate state
 * ------------------------------------------------------------------ */

export interface StuckRenewal {
  id: string;
  userEmail: string | null;
  attempts: number;
  /** True once attempts have hit the ceiling and the Pass will not be retried. */
  exhausted: boolean;
  autoRenewStatus: string | null;
  nextRenewalDate: string | null;
  lastFailureAt: string | null;
  pendingReference: string;
  /** The matching payment row, if one was written before the timeout. */
  transactionStatus: string | null;
}

/**
 * Passes whose last renewal charge has an outcome nobody knows.
 *
 * `pending_renewal_reference` is deliberately never cleared on give-up (0043):
 * it is "the only thread back to the money". So a non-null value means one of
 * two very different things, and the difference is `renewal_attempt_count`:
 *
 *   attempts < 3   still being retried on the daily cron. Fine, watch it.
 *   attempts >= 3  GIVEN UP. The customer may have been debited and lapsed
 *                  anyway, and nothing will resolve it automatically —
 *                  Paystack never answered, three times.
 *
 * The second case is the one this whole screen was worth building for, so it
 * is sorted to the top and counted separately.
 */
export async function stuckRenewals(): Promise<StuckRenewal[]> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase
    .from("user_passes")
    .select(
      "id, renewal_attempt_count, auto_renew_status, next_renewal_date, last_renewal_failure_at, pending_renewal_reference, profiles(email)",
    )
    .not("pending_renewal_reference", "is", null)
    .order("renewal_attempt_count", { ascending: false });
  if (error) throw error;

  const rows = data ?? [];
  if (rows.length === 0) return [];

  /*
   * The payment row is fetched separately and matched in TypeScript rather
   * than embedded. `payment_transactions.paystack_reference` is not a foreign
   * key to anything — it is Paystack's identifier — so PostgREST has no
   * relationship to traverse. Matching here is the honest version; inventing
   * an FK to make the join expressible would change the schema to suit a
   * screen.
   */
  const references = rows
    .map((r) => r.pending_renewal_reference)
    .filter((r): r is string => r !== null);
  const { data: payments, error: payError } = await supabase
    .from("payment_transactions")
    .select("paystack_reference, status")
    .in("paystack_reference", references);
  if (payError) throw payError;

  const statusByReference = new Map(
    (payments ?? []).map((p) => [p.paystack_reference, p.status]),
  );

  return rows.map((r) => ({
    id: r.id,
    userEmail: r.profiles?.email ?? null,
    attempts: r.renewal_attempt_count,
    exhausted: r.renewal_attempt_count >= MAX_INDETERMINATE_RENEWAL_ATTEMPTS,
    autoRenewStatus: r.auto_renew_status,
    nextRenewalDate: r.next_renewal_date,
    lastFailureAt: r.last_renewal_failure_at,
    pendingReference: r.pending_renewal_reference!,
    transactionStatus: statusByReference.get(r.pending_renewal_reference!) ?? null,
  }));
}

/* ------------------------------------------------------------------ *
 * Auto-Apply queue
 * ------------------------------------------------------------------ */

export interface QueueHealth {
  byStatus: Record<string, number>;
  /** Pending items older than a day — the queue's own definition of stale. */
  stalePending: number;
  oldestPendingAt: string | null;
}

/**
 * Auto-Apply queue health.
 *
 * `handed_off` is not a failure and must not read as one: Auto-Apply never
 * submits to external postings because there is no ATS integration, so an
 * external match is handed to the source site by design. Lumping it with
 * `dismissed` or `expired` would invent a problem.
 *
 * What IS worth seeing is `pending` that has aged. A queue item waits for its
 * user to confirm, so a large pending count is normal; a pending item from
 * last week means the match went unseen.
 */
export async function autoApplyQueueHealth(): Promise<QueueHealth> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase
    .from("auto_apply_queue")
    .select("status, queued_at");
  if (error) throw error;

  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const byStatus: Record<string, number> = {};
  let stalePending = 0;
  let oldestPendingAt: string | null = null;

  for (const row of data ?? []) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    if (row.status !== "pending") continue;
    if (new Date(row.queued_at).getTime() < dayAgo) stalePending += 1;
    if (!oldestPendingAt || row.queued_at < oldestPendingAt) oldestPendingAt = row.queued_at;
  }

  return { byStatus, stalePending, oldestPendingAt };
}

/* ------------------------------------------------------------------ *
 * Rate limiting
 * ------------------------------------------------------------------ */

export interface RateLimitBucket {
  bucket: string;
  windows: number;
  requests: number;
  distinctUsers: number;
  latestWindowStart: string;
  /** The bucket's configured ceiling, or null if the bucket is not in RATE_LIMITS. */
  limit: number | null;
  /** Windows in which the ceiling was actually reached — i.e. somebody got a 429. */
  windowsAtLimit: number;
  /** Highest count seen in any window, so "12 against a limit of 10" is visible. */
  peak: number;
}

/**
 * Rate-limit activity by bucket, over the last 24 hours.
 *
 * Deliberately aggregated and never per-user. `api_rate_limits` is keyed on
 * user_id, and a screen listing who hit which limit would be a behavioural
 * profile of named people — which is not what an operator needs to answer
 * "is something being throttled". The counts answer that; the names would
 * only tempt someone to act on them.
 *
 * EACH COUNT IS SHOWN AGAINST ITS CONFIGURED CEILING, and that is not a
 * nicety. A raw "12 requests" is unreadable; "12 against a limit of 10" says a
 * request was refused. This suggestion came from the session that spent half a
 * day on a CI failure whose only evidence was an ABSENCE — a 429 returns
 * before the credit charge and before the job_tailoring_requests insert, so a
 * throttled run leaves no ledger row, no request row and no retained log line.
 * The bucket row was the only trace, and a raw number would not have made it
 * obvious.
 *
 * `windowsAtLimit` counts windows that actually reached the ceiling, because
 * that is the thing worth alerting on; `peak` shows how far past it went,
 * since consume_rate_limit keeps counting after it starts refusing.
 */
export async function rateLimitBuckets(): Promise<RateLimitBucket[]> {
  const supabase = createServiceRoleClient();
  /*
   * TRUNCATED TO THE HOUR, and that is not a rounding preference.
   *
   * `window_start` is hour-truncated by consume_rate_limit. Comparing it
   * against a wall-clock `now - 24h` — 13:47, say — silently drops the 13:00
   * window at the far end, so the screen would claim 24 hours and show 23 plus
   * a fragment. The same mismatch, with `>` instead of `>=`, is what made me
   * report "no rate-limit rows at all" during the CI investigation on
   * 2026-08-29: the one window that mattered was exactly on the boundary, and
   * a strict comparison against a truncated column dropped precisely it.
   *
   * A filter that returns plausible-and-empty does not announce itself. On a
   * truncated column, truncate the bound too, and use `>=`.
   */
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  since.setUTCMinutes(0, 0, 0);
  const { data, error } = await supabase
    .from("api_rate_limits")
    .select("bucket, user_id, window_start, request_count")
    .gte("window_start", since.toISOString());
  if (error) throw error;

  const grouped = new Map<
    string,
    { windows: number; requests: number; users: Set<string>; latest: string; atLimit: number; peak: number }
  >();
  for (const row of data ?? []) {
    const configured = (RATE_LIMITS as Record<string, { limit: number } | undefined>)[row.bucket];
    const entry = grouped.get(row.bucket) ?? {
      windows: 0,
      requests: 0,
      users: new Set<string>(),
      latest: row.window_start,
      atLimit: 0,
      peak: 0,
    };
    entry.windows += 1;
    entry.requests += row.request_count;
    entry.users.add(row.user_id);
    if (row.window_start > entry.latest) entry.latest = row.window_start;
    if (configured && row.request_count >= configured.limit) entry.atLimit += 1;
    if (row.request_count > entry.peak) entry.peak = row.request_count;
    grouped.set(row.bucket, entry);
  }

  return [...grouped.entries()]
    .map(([bucket, e]) => ({
      bucket,
      windows: e.windows,
      requests: e.requests,
      distinctUsers: e.users.size,
      latestWindowStart: e.latest,
      limit: (RATE_LIMITS as Record<string, { limit: number } | undefined>)[bucket]?.limit ?? null,
      windowsAtLimit: e.atLimit,
      peak: e.peak,
    }))
    // Throttled buckets first — a bucket that refused somebody is the only
    // one that changes what an operator does next.
    .sort((a, b) => b.windowsAtLimit - a.windowsAtLimit || b.requests - a.requests);
}

/* ------------------------------------------------------------------ *
 * Ingest freshness — DERIVED, with the limits that implies
 * ------------------------------------------------------------------ */

export interface FeedFreshness {
  key: string;
  label: string;
  /** "configured" sources come from sources.config.ts; "observed" only from data. */
  configured: boolean;
  postings: number | null;
  open: number | null;
  lastCheckedAt: string | null;
  hoursSince: number | null;
  /** When the source was added to sources.config.ts (its `addedAt`), or null when the config carries no date (old by default). */
  configuredAt?: string | null;
  /** Employer-posted rows are not ingested at all — never stale, just not a feed. */
  notIngested?: boolean;
}

/**
 * When each feed last refreshed a row.
 *
 * THERE IS NO INGEST-RUN TABLE. Checked: nothing in `public` records runs, so
 * this is derived from `job_postings.last_checked_at` and
 * `scholarships.last_checked_at`, which the ingest writes on every upsert and
 * every close sweep.
 *
 * THE LIMITATION IS REAL AND IS STATED ON THE SCREEN, not just here. A run
 * that fetches successfully and finds nothing new touches no rows, so the
 * timestamp does not move — which is indistinguishable from the cron never
 * having fired. This measures "when this source last refreshed a posting",
 * not "when the ingest last ran". They coincide only while sources keep
 * returning data.
 *
 * A real `ingest_runs` table written by the cron — every run, including the
 * empty ones — is the honest fix and would make this exact rather than
 * indicative. It is a migration and a write path, so it is a documented
 * follow-up rather than part of a read-only milestone.
 *
 * CONFIGURED-BUT-ABSENT SOURCES ARE SHOWN, not omitted. Joining the observed
 * set against JOB_SOURCES turns "a source that has never yielded anything"
 * from an invisible row into a visible "never seen" — which is the failure
 * this screen most needs to catch, and the one a pure GROUP BY would hide.
 */
export async function feedFreshness(): Promise<FeedFreshness[]> {
  const supabase = createServiceRoleClient();

  const { data: postings, error } = await supabase
    .from("job_postings")
    .select("external_source, status, expires_at, last_checked_at");
  if (error) throw error;

  const observed = new Map<string, { postings: number; open: number; last: string | null }>();
  for (const row of postings ?? []) {
    const key = row.external_source ?? "(internal)";
    const entry = observed.get(key) ?? { postings: 0, open: 0, last: null };
    entry.postings += 1;
    if (isOpen(row)) entry.open += 1;
    if (row.last_checked_at && (!entry.last || row.last_checked_at > entry.last)) {
      entry.last = row.last_checked_at;
    }
    observed.set(key, entry);
  }

  const hoursSince = (iso: string | null) =>
    iso === null ? null : Math.round(((Date.now() - new Date(iso).getTime()) / 3_600_000) * 10) / 10;

  const rows: FeedFreshness[] = [];

  // Every configured job source, whether or not it has ever produced a row.
  for (const config of JOB_SOURCES) {
    const key = externalSourceKey(config);
    const seen = observed.get(key);
    observed.delete(key);
    rows.push({
      key,
      label: key,
      configured: true,
      postings: seen?.postings ?? 0,
      open: seen?.open ?? 0,
      lastCheckedAt: seen?.last ?? null,
      hoursSince: hoursSince(seen?.last ?? null),
      configuredAt: config.addedAt ?? null,
    });
  }

  // Anything left in the data that is no longer configured — a source removed
  // from the config still has its postings, and hiding them would make an
  // orphaned feed invisible.
  for (const [key, seen] of observed) {
    const internal = key === "(internal)";
    rows.push({
      key,
      label: internal ? "Employer-posted" : key,
      configured: false,
      postings: seen.postings,
      open: seen.open,
      lastCheckedAt: seen.last,
      hoursSince: hoursSince(seen.last),
      // Not a feed and never refreshed by anything. Without this it reads as
      // the most stale source on the page, which is a false alarm — and a
      // dashboard that cries wolf is one nobody reads.
      notIngested: internal,
    });
  }

  const { data: scholarships, error: schError } = await supabase
    .from("scholarships")
    .select("last_checked_at, moderation_status");
  if (schError) throw schError;

  let schLast: string | null = null;
  let schVerified = 0;
  for (const s of scholarships ?? []) {
    if (s.last_checked_at && (!schLast || s.last_checked_at > schLast)) schLast = s.last_checked_at;
    if (s.moderation_status === "verified") schVerified += 1;
  }
  rows.push({
    key: "scholarships",
    label: "Scholarships",
    configured: true,
    postings: scholarships?.length ?? 0,
    open: schVerified,
    lastCheckedAt: schLast,
    hoursSince: hoursSince(schLast),
  });

  return rows;
}

/* ------------------------------------------------------------------ *
 * Credential events on operator accounts
 * ------------------------------------------------------------------ */

export interface OperatorCredentialEvent {
  action: "user_recovery_requested" | "user_modified" | string;
  operatorEmail: string;
  occurredAt: string;
  ip: string | null;
  /**
   * Within the attention window. Computed here rather than in the page: the
   * page is a render path, and `Date.now()` during render is both impure and
   * (lint caught this) forbidden — but it also belongs with the data, because
   * "recent" is what the nav badge counts and the two must not drift.
   */
  recent: boolean;
}

/** Recent enough that a legitimate reset stops being flagged. */
export const CREDENTIAL_EVENT_ATTENTION_DAYS = 7;

/**
 * Password recoveries and account modifications on ADMIN accounts.
 *
 * WHY THIS IS HERE AT ALL. `admin_audit_log` records what an operator DID.
 * Nothing recorded something being done TO an operator's account — and since
 * the seeker forgot-password flow shipped, an admin password is resettable
 * from the public /login page by whoever controls that inbox. That is the
 * ordinary consequence of email recovery rather than a defect, and excluding
 * operators from reset would be worse (an enumeration oracle, plus no recovery
 * for a locked-out operator). What was missing was visibility, which is this.
 *
 * IT READS AN EVENT GOTRUE ALREADY WRITES, so there is no write path of ours
 * to fail, and it is RETROACTIVE — it covers resets that happened before this
 * shipped.
 *
 * The scoping to operators lives in 0067's function body, not here, and is not
 * a parameter: `auth.audit_log_entries` holds events for every user and its
 * payload carries email addresses, so a caller must not be able to widen it.
 *
 * `user_modified` DOES NOT MEAN "the password changed". GoTrue does not record
 * which field moved, so it is surfaced under its own label rather than folded
 * in — an unexplained modification on an operator account is worth a look on
 * its own terms, and conflating the two would turn a real signal into a false
 * claim.
 */
export async function operatorCredentialEvents(): Promise<OperatorCredentialEvent[]> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase.rpc("operator_credential_events", {});
  if (error) throw error;

  const cutoff = Date.now() - CREDENTIAL_EVENT_ATTENTION_DAYS * 24 * 60 * 60 * 1000;
  return (data ?? []).map((e) => ({
    action: e.event_action,
    operatorEmail: e.operator_email,
    occurredAt: e.occurred_at,
    ip: e.event_ip ?? null,
    recent: new Date(e.occurred_at).getTime() >= cutoff,
  }));
}

export interface PaymentNeedingRefund {
  sessionId: string;
  amountNgn: number;
  /** When the session was marked (updated_at): when the late payment was settled. */
  markedAt: string;
  /** The booked slot's start, which is why the payment could not be honoured. */
  sessionStart: string;
  /** Paystack's reference for the successful charge, to refund it by. Null only if no successful transaction is on record. */
  reference: string | null;
}

/**
 * Mentor sessions whose payment arrived after the booking had lapsed (migration 0203's settle_late_mentor_payment) and whose
 * slot could not be restored, so the money must be returned. Oldest first. Aggregated for an operator: ids, amounts and a
 * Paystack reference, no names or emails.
 */
export async function paymentsNeedingRefund(): Promise<PaymentNeedingRefund[]> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase
    .from("mentorship_sessions")
    .select("id, price_ngn, updated_at, scheduled_start")
    .eq("status", "payment_needs_refund")
    .order("updated_at", { ascending: true });
  if (error) throw error;
  const rows = data ?? [];
  if (rows.length === 0) return [];

  // Matched in TypeScript, not embedded: payment_transactions.product_id is not a foreign key (see stuckRenewals).
  const { data: payments, error: payError } = await supabase
    .from("payment_transactions")
    .select("product_id, paystack_reference")
    .eq("product_type", "mentor_session")
    .eq("status", "success")
    .in("product_id", rows.map((r) => r.id));
  if (payError) throw payError;
  const referenceBySession = new Map((payments ?? []).map((p) => [p.product_id, p.paystack_reference]));

  return rows.map((r) => ({
    sessionId: r.id,
    amountNgn: r.price_ngn,
    markedAt: r.updated_at,
    sessionStart: r.scheduled_start,
    reference: referenceBySession.get(r.id) ?? null,
  }));
}

/**
 * What the nav badge counts: things that will not fix themselves.
 *
 * Deliberately NOT "everything unusual". A Pass on attempt 1 of 3 is being
 * retried by the daily cron and needs nobody; counting it would make the badge
 * permanently non-zero and therefore ignorable — the failure mode every other
 * badge here was designed to avoid.
 *
 * Two things qualify, and both need a person:
 *   * a renewal that has exhausted its attempts — a charge of unknown outcome
 *     that nothing will resolve automatically;
 *   * a configured source that has never produced a posting, which is either
 *     a broken integration or a config that was never right.
 */
export const NEW_SOURCE_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * A configured source that has never produced a posting counts toward the badge only once it has had a day to produce one: a source added this afternoon has not failed yet. A source with no
 * configuration date is old (it counts), so a missing date can only ever make the badge louder, not quieter.
 */
export function countsAsNeverSeen(feed: { configured: boolean; lastCheckedAt: string | null; configuredAt?: string | null }, now: number = Date.now()): boolean {
  if (!feed.configured || feed.lastCheckedAt !== null) return false;
  if (!feed.configuredAt) return true;
  const since = new Date(feed.configuredAt).getTime();
  if (Number.isNaN(since)) return true;
  return now - since >= NEW_SOURCE_GRACE_MS;
}

export async function opsAttentionCount(): Promise<number> {
  const [renewals, feeds, credentials, refunds] = await Promise.all([
    stuckRenewals(),
    feedFreshness(),
    operatorCredentialEvents(),
    paymentsNeedingRefund(),
  ]);
  const exhausted = renewals.filter((r) => r.exhausted).length;
  const neverSeen = feeds.filter((f) => countsAsNeverSeen(f)).length;

  /*
   * Credential events count only while RECENT. An operator who legitimately
   * reset their own password should be noticed, and should stop being flagged
   * a week later — a badge that counts every event forever is permanently
   * non-zero, which is the same as being off.
   */
  const recentCredentialEvents = credentials.filter((e) => e.recent).length;

  // A payment that landed on a lapsed mentor booking and could not be restored is money that is held for nothing. It
  // will not fix itself, and it never ages out of mattering until someone refunds it, so every one counts (0203).
  return exhausted + neverSeen + recentCredentialEvents + refunds.length;
}

/* ------------------------------------------------------------------ *
 * Storage usage
 * ------------------------------------------------------------------ */

/**
 * Supabase's free-plan ceilings, hardcoded.
 *
 * NOT FETCHED, and the reason is the same one that keeps egress off this page
 * entirely: asking Supabase "what plan am I on and what does it include"
 * requires the Management API and a personal access token, which is exactly
 * the credential this feature is deliberately not introducing yet. Fetching
 * one number dynamically while hardcoding the other would be the worst of both
 * — a token dependency for no extra insight.
 *
 * So it is a constant with a date on it. If the plan changes, this number is
 * wrong and the percentage below is wrong with it, which is why the panel
 * names the plan it is comparing against rather than just showing a bare "%".
 * Verified against the account 2026-09-08.
 */
export const FREE_PLAN_STORAGE_BYTES = 1024 * 1024 * 1024; // 1 GB
export const FREE_PLAN_EGRESS_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB / month

export interface StorageBucketUsage {
  bucket: string;
  isPublic: boolean;
  objects: number;
  bytes: number;
}

export interface StorageUsage {
  buckets: StorageBucketUsage[];
  totalBytes: number;
  totalObjects: number;
  /** Fraction of the free plan's storage ceiling, 0–1+ (can exceed 1). */
  fractionOfPlan: number;
  /** Set when the figures could not be read at all — see the panel's own note. */
  error: string | null;
}

/**
 * Bytes and object counts per Storage bucket.
 *
 * ── WHY THIS ONE NEEDED A MIGRATION WHEN NOTHING ELSE HERE DID ────────────
 *
 * This module's header says the service role already reads everything it
 * needs. That remains true — `storage.objects` included:
 *
 *     has_table_privilege('service_role','storage.objects','SELECT')  ->  true
 *
 * But the application does not reach Postgres directly, it reaches PostgREST,
 * and PostgREST does not expose the `storage` schema:
 *
 *     supabase.schema("storage").from("objects").select("id")
 *       ->  PGRST106  Invalid schema: storage
 *
 * Measured with a real request and the real key, not reasoned about. The grant
 * question and the reachability question have different answers, and only
 * checking the first would have produced a confident wrong "no migration
 * needed". 0113 adds a SECURITY DEFINER function that returns this aggregate
 * and nothing else — no names, no paths, no per-object rows — callable by
 * `service_role` alone.
 *
 * DEGRADES TO A STATED ERROR, never to a plausible zero. "0 bytes used" and
 * "we could not read it" look identical on a dashboard and mean opposite
 * things; this repo's own standing lesson is that an empty result is a claim.
 */
export async function storageUsage(): Promise<StorageUsage> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase.rpc("storage_bucket_usage");

  if (error) {
    console.error("[ops] could not read storage usage:", error.message);
    return { buckets: [], totalBytes: 0, totalObjects: 0, fractionOfPlan: 0, error: error.message };
  }

  const buckets: StorageBucketUsage[] = (data ?? []).map((r) => ({
    bucket: r.bucket_id,
    isPublic: r.is_public,
    // bigint arrives as a string over PostgREST; Number is safe well past any
    // plausible free-tier total, and the alternative (BigInt) would not
    // survive JSON serialisation into a Server Component's props.
    objects: Number(r.object_count),
    bytes: Number(r.bytes),
  }));

  const totalBytes = buckets.reduce((sum, b) => sum + b.bytes, 0);
  return {
    buckets,
    totalBytes,
    totalObjects: buckets.reduce((sum, b) => sum + b.objects, 0),
    fractionOfPlan: totalBytes / FREE_PLAN_STORAGE_BYTES,
    error: null,
  };
}

/** Bytes as something a person can read at a glance. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
