import type {
  AdminMessageKind,
  AdminRecipientOutcome,
  ClaimNotificationArgs,
  ClaimNotificationResult,
  MarkNotificationSentArgs,
  NotificationChannel,
  RecordAdminMessageProgressArgs,
  ReleaseNotificationArgs,
} from "../contract";
import { NOTIFICATION_FLAGS } from "../contract";
import type { DeliverRequest, DeliverSummary } from "../push/deliver";

/**
 * ADMIN-MSG-DISPATCH-1. Delivers the in-app and push channels of one admin message that is `sending`, and finishes the message when every channel has settled. The email channel keeps its own
 * runner (run-email.ts); this module never sends an email.
 *
 * Every dependency arrives as a port so the rules are tested without a database or a network. The real bindings are in dispatch-real.ts.
 *
 * Rules that are easy to break:
 *   - Nothing here ever RELEASES a held claim. A claim whose outcome is unknown (the process died between the claim and the send) could have reached the person; releasing it could send twice.
 *   - A held claim that is younger than STALE_CLAIM_MS blocks finish (the other run may still be working). One that is older does not: finish runs and counts it failed ("outcome unknown").
 *   - An in-app row is written only by the run that took the claim, and a promotion's in-app copy needs the person's promotions switch (email_promotions); no preference row means no copy.
 */

/** A held push or in-app claim older than this no longer blocks finishing the message. */
export const STALE_CLAIM_MS = 15 * 60_000;
/** One run stops starting new batches after this long; "Continue sending" does the rest. */
export const DISPATCH_BUDGET_MS = 60_000;
export const DISPATCH_BATCH_SIZE = 25;
/** The database returns at most this many rows per read (max_rows). A read that returns exactly this many may have been cut: more may exist, so the run never reports settled and never finishes. */
export const QUEUE_READ_CAP = 1000;

export type DispatchMessage = { id: string; kind: AdminMessageKind; title: string; body: string; link_path: string | null; channels: NotificationChannel[]; status: string };

export type DispatchPrefs = { pushEnabled: boolean; pushPromotions: boolean; emailPromotions: boolean };

export type OpenClaim = { userId: string; channel: NotificationChannel; claimedAt: string };

export interface DispatchStore {
  getMessage(messageId: string): Promise<DispatchMessage | null>;
  /** In-app recipients with no delivery claim for this message yet (a released claim counts as handled): the first QUEUE_READ_CAP of them. */
  queuedInapp(messageId: string): Promise<string[]>;
  /** Push recipients with no push outcome yet: the first QUEUE_READ_CAP of them. */
  queuedPush(messageId: string): Promise<string[]>;
  setPushOutcome(messageId: string, userIds: readonly string[], outcome: AdminRecipientOutcome): Promise<void>;
  /**
   * Claims for this message that are neither sent nor released. A push claim is listed only while the person's push outcome is still empty (the person is still queued).
   * `truncated` is true when the underlying read returned QUEUE_READ_CAP rows or more, so claims may be missing from the list.
   */
  openClaims(messageId: string): Promise<{ claims: OpenClaim[]; truncated: boolean }>;
  /** A person with no preference row is absent from the map. */
  prefs(userIds: readonly string[]): Promise<Map<string, DispatchPrefs>>;
  /** Whether the person's account is gone or scheduled for deletion. */
  unavailable(userIds: readonly string[]): Promise<Set<string>>;
}

export type DispatchDeps = {
  store: DispatchStore;
  flags(key: string): Promise<boolean>;
  now(): Date;
  /** Writes one inbox row. Throws on failure. */
  writeInbox(userId: string, content: { title: string; body: string; link: string | null }): Promise<void>;
  claim(args: ClaimNotificationArgs): Promise<ClaimNotificationResult>;
  release(args: ReleaseNotificationArgs): Promise<void>;
  markSent(args: MarkNotificationSentArgs): Promise<void>;
  deliverPush(request: DeliverRequest): Promise<DeliverSummary>;
  recordProgress(args: RecordAdminMessageProgressArgs): Promise<void>;
  finish(messageId: string): Promise<void>;
  log(line: string): void;
};

export type DispatchStatus = "settled" | "finished" | "held_open_claims" | "budget_reached" | "stopped_flag" | "stopped_push_key" | "not_sending";

export type DispatchResult = {
  status: DispatchStatus;
  inapp: { sent: number; failed: number; skipped: number; held: number };
  push: { sent: number; failed: number; skipped: number; held: number };
  /** Held claims older than STALE_CLAIM_MS, each counted failed exactly once (in the push loop for push, at finish for in-app). */
  outcomeUnknown: number;
  remainingInapp: number;
  remainingPush: number;
  finished: boolean;
};

export type DispatchOptions = {
  /** Finish the message when non-email channels have settled. Default: true when the message has no email channel. */
  finishWhenDone?: boolean;
  budgetMs?: number;
};

const zero = () => ({ sent: 0, failed: 0, skipped: 0, held: 0 });

async function flagsOpen(deps: DispatchDeps, message: DispatchMessage): Promise<boolean> {
  const required: string[] = [NOTIFICATION_FLAGS.master, NOTIFICATION_FLAGS.adminMessaging];
  if (message.kind === "promotion") required.push(NOTIFICATION_FLAGS.adminPromotions);
  for (const key of required) {
    try {
      if (!(await deps.flags(key))) return false;
    } catch {
      return false; // a flag that cannot be read is a flag that is off
    }
  }
  return true;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function isStaleClaim(claimedAt: string, now: Date): boolean {
  return now.getTime() - new Date(claimedAt).getTime() >= STALE_CLAIM_MS;
}

type Stop = "flag" | "budget" | "key" | null;

export async function dispatchAdminMessage(deps: DispatchDeps, messageId: string, options: DispatchOptions = {}): Promise<DispatchResult> {
  const { store } = deps;
  const result: DispatchResult = { status: "not_sending", inapp: zero(), push: zero(), outcomeUnknown: 0, remainingInapp: 0, remainingPush: 0, finished: false };
  const message = await store.getMessage(messageId);
  if (!message || message.status !== "sending") return result;

  const wantsInapp = message.channels.includes("inapp");
  const wantsPush = message.channels.includes("push");
  const wantsEmail = message.channels.includes("email");
  const finishWhenDone = options.finishWhenDone ?? !wantsEmail;
  const startedAt = deps.now().getTime();
  const budget = options.budgetMs ?? DISPATCH_BUDGET_MS;
  const subject = messageId;
  let stop: Stop = null;
  let mayHaveMore = false;
  const note = <T>(rows: T[]): T[] => {
    if (rows.length >= QUEUE_READ_CAP) mayHaveMore = true;
    return rows;
  };

  const overBudget = (): boolean => {
    if (deps.now().getTime() - startedAt < budget) return false;
    stop = "budget";
    return true;
  };

  const checkpoint = async (): Promise<boolean> => {
    if (!(await flagsOpen(deps, message))) {
      stop = "flag";
      return false;
    }
    if (deps.now().getTime() - startedAt >= budget) {
      stop = "budget";
      return false;
    }
    return true;
  };

  /* ---- in-app ---- */
  if (wantsInapp) {
    const queued = note(await store.queuedInapp(messageId));
    for (const batch of chunk(queued, DISPATCH_BATCH_SIZE)) {
      if (!(await checkpoint())) break;
      const prefs = message.kind === "promotion" ? await store.prefs(batch) : new Map<string, DispatchPrefs>();
      const gone = await store.unavailable(batch);
      for (const userId of batch) {
        if (overBudget()) break;
        if (gone.has(userId) || (message.kind === "promotion" && prefs.get(userId)?.emailPromotions !== true)) {
          // Handled once, without a message: take the claim and hand it back, so the person is not queued again.
          const skippedClaim = await deps.claim({ p_user: userId, p_kind: "admin_message", p_subject: subject, p_channel: "inapp" }).catch(() => null);
          if (skippedClaim && skippedClaim.id !== null) await deps.release({ p_id: skippedClaim.id, p_reason: "pre_send_failure" }).catch(() => undefined);
          result.inapp.skipped += 1;
          continue;
        }
        let claim: ClaimNotificationResult;
        try {
          claim = await deps.claim({ p_user: userId, p_kind: "admin_message", p_subject: subject, p_channel: "inapp" });
        } catch {
          // The database could not be asked: nothing was claimed, so nothing is counted and the person stays queued for the next run.
          continue;
        }
        if (claim.id === null) {
          result.inapp.held += 1;
          continue;
        }
        try {
          await deps.writeInbox(userId, { title: message.title, body: message.body, link: message.link_path });
        } catch {
          await deps.release({ p_id: claim.id, p_reason: "pre_send_failure" }).catch(() => undefined);
          result.inapp.failed += 1;
          continue;
        }
        await deps.markSent({ p_id: claim.id }).catch(() => undefined);
        result.inapp.sent += 1;
      }
      if (stop !== null) break;
    }
    if (result.inapp.sent + result.inapp.failed + result.inapp.skipped > 0) {
      await deps.recordProgress({ p_message: messageId, p_sent: result.inapp.sent, p_failed: result.inapp.failed, p_skipped: result.inapp.skipped });
    }
  }

  /* ---- push ---- */
  if (wantsPush && stop === null) {
    const queued = note(await store.queuedPush(messageId));
    outer: for (const batch of chunk(queued, DISPATCH_BATCH_SIZE)) {
      if (!(await checkpoint())) break;
      const prefs = await store.prefs(batch);
      const gone = await store.unavailable(batch);
      const heldClaims = new Map((await store.openClaims(messageId)).claims.filter((c) => c.channel === "push").map((c) => [c.userId, c.claimedAt]));
      const outcomes = new Map<AdminRecipientOutcome, string[]>();
      const put = (outcome: AdminRecipientOutcome, userId: string) => outcomes.set(outcome, [...(outcomes.get(outcome) ?? []), userId]);
      for (const userId of batch) {
        if (overBudget()) break;
        const pref = prefs.get(userId);
        if (gone.has(userId)) {
          put("skipped_deleted", userId);
          continue;
        }
        // No preference row is no consent: fail closed.
        if (!pref || !pref.pushEnabled || (message.kind === "promotion" && !pref.pushPromotions)) {
          put("skipped_opted_out", userId);
          continue;
        }
        const summary = await deps
          .deliverPush({ userId, kind: "admin_message", subject, url: message.link_path ?? "/dashboard", badge: null })
          .catch(() => null);
        // deliverPush does not throw for a delivery problem; if it does, whether anything reached the person is unknown, so they are left queued (a repeat finds any open claim and treats it as held).
        if (summary === null) continue;
        if (summary.skipped === "kill" || summary.skipped === "flag_off") {
          stop = "flag";
          break;
        }
        if (summary.skipped === "deleting") put("skipped_deleted", userId);
        else if (summary.sent > 0) put("sent", userId);
        else if (summary.refusals.already_claimed > 0) {
          const claimedAt = heldClaims.get(userId);
          if (claimedAt !== undefined && isStaleClaim(claimedAt, deps.now())) {
            // An earlier attempt claimed this person more than STALE_CLAIM_MS ago and never recorded a result: counted failed, once, and reported as unknown. The claim itself is left alone.
            put("failed", userId);
            result.outcomeUnknown += 1;
          } else result.push.held += 1;
        }
        else if (summary.refusals.quiet_hours > 0) put("skipped_quiet_hours", userId);
        else if (summary.refusals.budget_cap > 0) put("skipped_cap", userId);
        else if (summary.devices === 0 || summary.refusals.device_unavailable > 0) put("skipped_inactive", userId);
        else put("failed", userId);
        if (summary.stopped) {
          stop = "key";
          break;
        }
      }
      for (const [outcome, ids] of outcomes) {
        await store.setPushOutcome(messageId, ids, outcome);
        if (outcome === "sent") result.push.sent += ids.length;
        else if (outcome === "failed") result.push.failed += ids.length;
        else result.push.skipped += ids.length;
      }
      if (stop !== null) break outer;
    }
    if (result.push.sent + result.push.failed + result.push.skipped > 0) {
      await deps.recordProgress({ p_message: messageId, p_sent: result.push.sent, p_failed: result.push.failed, p_skipped: result.push.skipped });
    }
  }

  /* ---- what is left ---- */
  const remainingInappRows = wantsInapp ? note(await store.queuedInapp(messageId)) : [];
  const remainingPushRows = wantsPush ? note(await store.queuedPush(messageId)) : [];
  result.remainingInapp = remainingInappRows.length;
  result.remainingPush = remainingPushRows.length;
  const claimsRead = await store.openClaims(messageId);
  if (claimsRead.truncated) mayHaveMore = true;
  const open = claimsRead.claims.filter((c) => c.channel === "inapp" || c.channel === "push");
  const now = deps.now();
  const fresh = open.filter((c) => !isStaleClaim(c.claimedAt, now));
  const stale = open.filter((c) => isStaleClaim(c.claimedAt, now));
  // A person who is still queued only because a fresh claim holds them is waiting, not unreached.
  const heldPush = new Set(fresh.filter((c) => c.channel === "push").map((c) => c.userId));
  const unreachedPush = remainingPushRows.filter((id) => !heldPush.has(id)).length;

  if (stop === "flag") result.status = "stopped_flag";
  else if (stop === "key") result.status = "stopped_push_key";
  else if (stop === "budget" || mayHaveMore || result.remainingInapp + unreachedPush > 0) result.status = "budget_reached";
  else if (fresh.length > 0) result.status = "held_open_claims";
  else result.status = "settled";

  if (result.status === "settled" && finishWhenDone) {
    result.outcomeUnknown += stale.length;
    if (stale.length > 0) await deps.recordProgress({ p_message: messageId, p_sent: 0, p_failed: stale.length, p_skipped: 0 });
    try {
      await deps.finish(messageId);
      result.finished = true;
      result.status = "finished";
    } catch {
      // a second finish (an overlapping run) is refused as invalid state: the message is already done
      result.status = "settled";
    }
  } else if (result.status === "settled") {
    result.outcomeUnknown += stale.length;
  }
  deps.log(`admin message ${messageId}: dispatch ${result.status}, in-app ${result.inapp.sent}/${result.inapp.failed}/${result.inapp.skipped}, push ${result.push.sent}/${result.push.failed}/${result.push.skipped}, unknown ${result.outcomeUnknown}`);
  return result;
}
