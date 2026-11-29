import type { AdminRecipientOutcome, ClaimNotificationArgs, ClaimNotificationResult, NotificationChannel } from "@/lib/notifications/contract";
import type { DeliverRequest, DeliverSummary } from "@/lib/notifications/push/deliver";
import type { DispatchDeps, DispatchMessage, DispatchPrefs, DispatchStore } from "@/lib/notifications/admin-messages/dispatch";

/** An in-memory world for the dispatcher: a ledger with the open-key rule, an inbox, recipients, preferences and a scripted push result. */
export type Ledger = { id: string; user: string; channel: NotificationChannel; claimedAt: Date; sent: boolean; released: boolean };

export function emptyPush(over: Partial<DeliverSummary> = {}): DeliverSummary {
  return { skipped: null, devices: 1, sent: 1, released: 0, revoked: 0, suppressed: 0, refusals: { quiet_hours: 0, budget_cap: 0, device_unavailable: 0, already_claimed: 0 }, stopped: false, ...over };
}

export function makeWorld(
  opts: {
    users?: string[];
    channels?: NotificationChannel[];
    kind?: "service_announcement" | "promotion";
    prefs?: Record<string, DispatchPrefs | undefined>;
    flagsOff?: string[];
    start?: Date;
    /** The database's row cap per read (max_rows). Default: no cap. */
    cap?: number;
  } = {},
) {
  const users = opts.users ?? ["u1", "u2"];
  const cap = opts.cap ?? Number.MAX_SAFE_INTEGER;
  const message: DispatchMessage = {
    id: "m1",
    kind: opts.kind ?? "service_announcement",
    title: "Title",
    body: "Body",
    link_path: "/dashboard",
    channels: opts.channels ?? ["inapp", "push"],
    status: "sending",
  };
  let clock = opts.start ?? new Date("2026-11-29T12:00:00Z");
  const ledger: Ledger[] = [];
  const inbox: Array<{ user: string; title: string }> = [];
  const pushOutcome = new Map<string, AdminRecipientOutcome | null>(users.map((u) => [u, null]));
  const progress: Array<{ sent: number; failed: number; skipped: number }> = [];
  const flagsOff = new Set(opts.flagsOff ?? []);
  const gone = new Set<string>();
  const log = { finishes: 0, pushRequests: [] as DeliverRequest[], releases: [] as string[], flagReads: 0 };
  const behaviour = {
    inboxFails: false,
    openClaimsTruncated: false,
    claimThrows: false,
    push: ((): DeliverSummary => emptyPush()) as (request: DeliverRequest) => DeliverSummary,
    afterPush: ((): void => undefined) as (userId: string) => void,
    onWrite: ((): void => undefined) as (userId: string) => void,
  };
  let seq = 0;

  const store: DispatchStore = {
    getMessage: async () => ({ ...message }),
    queuedInapp: async () => users.filter((u) => !ledger.some((l) => l.user === u && l.channel === "inapp")).slice(0, cap),
    queuedPush: async () => users.filter((u) => pushOutcome.get(u) === null).slice(0, cap),
    setPushOutcome: async (_id, ids, outcome) => ids.forEach((u) => pushOutcome.set(u, outcome)),
    // Mirrors the real query: a push claim is listed only while the person's push outcome is empty; the read is cut at the database's row cap.
    openClaims: async () => {
      const raw = ledger.filter((l) => !l.sent && !l.released);
      const claims = raw
        .slice(0, cap)
        .filter((l) => l.channel !== "push" || pushOutcome.get(l.user) === null)
        .map((l) => ({ userId: l.user, channel: l.channel, claimedAt: l.claimedAt.toISOString() }));
      return { claims, truncated: behaviour.openClaimsTruncated || raw.length >= cap };
    },
    prefs: async (ids) => new Map(ids.flatMap((u) => (opts.prefs && u in opts.prefs ? (opts.prefs[u] ? [[u, opts.prefs[u]!] as const] : []) : [[u, { pushEnabled: true, pushPromotions: true, emailPromotions: true }] as const]))),
    unavailable: async (ids) => new Set(ids.filter((u) => gone.has(u))),
  };

  const claim = async (args: ClaimNotificationArgs): Promise<ClaimNotificationResult> => {
    if (behaviour.claimThrows) throw new Error("db");
    if (ledger.some((l) => l.user === args.p_user && l.channel === args.p_channel && !l.released)) return { id: null, refused: "already_claimed" };
    const row: Ledger = { id: `c${(seq += 1)}`, user: args.p_user, channel: args.p_channel, claimedAt: clock, sent: false, released: false };
    ledger.push(row);
    return { id: row.id, refused: null };
  };

  const deps: DispatchDeps = {
    store,
    flags: async (key) => {
      log.flagReads += 1;
      return !flagsOff.has(key);
    },
    now: () => clock,
    writeInbox: async (user, content) => {
      behaviour.onWrite(user);
      if (behaviour.inboxFails) throw new Error("insert");
      inbox.push({ user, title: content.title });
    },
    claim,
    release: async ({ p_id }) => {
      log.releases.push(p_id);
      const row = ledger.find((l) => l.id === p_id);
      if (row) row.released = true;
    },
    markSent: async ({ p_id }) => {
      const row = ledger.find((l) => l.id === p_id);
      if (row) row.sent = true;
    },
    deliverPush: async (request) => {
      log.pushRequests.push(request);
      const out = behaviour.push(request);
      behaviour.afterPush(request.userId);
      return out;
    },
    recordProgress: async ({ p_sent, p_failed, p_skipped }) => void progress.push({ sent: p_sent, failed: p_failed, skipped: p_skipped }),
    finish: async () => {
      if (message.status !== "sending") throw new Error("invalid_state");
      log.finishes += 1;
      message.status = "sent";
    },
    log: () => undefined,
  };

  /** A push sender that behaves like the ledger: a person with an open push claim is refused as already_claimed, anyone else is sent to and their claim is closed. */
  const ledgerAwarePush = () => {
    behaviour.push = (request) => {
      if (ledger.some((l) => l.user === request.userId && l.channel === "push" && !l.released)) return emptyPush({ sent: 0, suppressed: 1, refusals: { quiet_hours: 0, budget_cap: 0, device_unavailable: 0, already_claimed: 1 } });
      ledger.push({ id: `p${(seq += 1)}`, user: request.userId, channel: "push", claimedAt: clock, sent: true, released: false });
      return emptyPush();
    };
  };

  return {
    ledgerAwarePush,
    message,
    deps,
    ledger,
    inbox,
    pushOutcome,
    progress,
    log,
    behaviour,
    gone,
    flagsOff,
    advance: (ms: number) => void (clock = new Date(clock.getTime() + ms)),
    /** An open claim nobody finished: the process died between claim and mark. */
    addOpenClaim: (user: string, channel: NotificationChannel, ageMs: number) => void ledger.push({ id: `o${(seq += 1)}`, user, channel, claimedAt: new Date(clock.getTime() - ageMs), sent: false, released: false }),
  };
}
