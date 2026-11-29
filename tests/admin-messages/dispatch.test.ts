import { describe, expect, it } from "vitest";
import { DISPATCH_BATCH_SIZE, QUEUE_READ_CAP, STALE_CLAIM_MS, dispatchAdminMessage } from "@/lib/notifications/admin-messages/dispatch";
import { emptyPush, makeWorld } from "./dispatch-support";

const refusal = (name: "quiet_hours" | "budget_cap" | "device_unavailable" | "already_claimed") => emptyPush({ sent: 0, suppressed: 1, refusals: { quiet_hours: 0, budget_cap: 0, device_unavailable: 0, already_claimed: 0, [name]: 1 } });

describe("in-app", () => {
  it("dispatch-inapp-writes-one-row-per-recipient", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1", "u2", "u3"] });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox.map((i) => i.user).sort()).toEqual(["u1", "u2", "u3"]);
    expect(r.inapp.sent).toBe(3);
  });
  it("dispatch-inapp-twice-writes-once (overlap)", async () => {
    const w = makeWorld({ channels: ["inapp"] });
    await Promise.all([dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false }), dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false })]);
    await dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false });
    expect(w.inbox).toHaveLength(2);
  });
  it("dispatch-inapp-insert-failure-releases-claim", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1"] });
    w.behaviour.inboxFails = true;
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.inapp.failed).toBe(1);
    expect(w.ledger[0].released).toBe(true);
    expect(w.inbox).toHaveLength(0);
  });
  it("the claim is taken before the inbox insert", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1"] });
    let claimsAtWrite = -1;
    w.behaviour.onWrite = () => void (claimsAtWrite = w.ledger.length);
    await dispatchAdminMessage(w.deps, "m1");
    expect(claimsAtWrite).toBe(1);
  });
});

describe("in-app promotion consent (email_promotions)", () => {
  it("a promotion goes in-app only to a person whose promotions switch is on", async () => {
    const w = makeWorld({ channels: ["inapp"], kind: "promotion", users: ["on", "off"], prefs: { on: { pushEnabled: true, pushPromotions: true, emailPromotions: true }, off: { pushEnabled: true, pushPromotions: true, emailPromotions: false } } });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox.map((i) => i.user)).toEqual(["on"]);
    expect(r.inapp).toMatchObject({ sent: 1, skipped: 1 });
  });
  it("a promotion with NO preference row fails closed: no inbox row", async () => {
    const w = makeWorld({ channels: ["inapp"], kind: "promotion", users: ["norow"], prefs: { norow: undefined } });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox).toHaveLength(0);
    expect(r.inapp.skipped).toBe(1);
  });
  it("an announcement needs no promotions switch, with or without a preference row", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["a", "b"], prefs: { a: { pushEnabled: false, pushPromotions: false, emailPromotions: false }, b: undefined } });
    await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox).toHaveLength(2);
  });
  it("a skipped person is handled once: a second run does not queue them again", async () => {
    const w = makeWorld({ channels: ["inapp"], kind: "promotion", users: ["off"], prefs: { off: { pushEnabled: true, pushPromotions: true, emailPromotions: false } } });
    await dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false });
    const again = await dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false });
    expect(again.remainingInapp).toBe(0);
    expect(again.inapp.skipped).toBe(0);
  });
});

describe("push", () => {
  it("dispatch-push-sent-sets-outcome-and-counts", async () => {
    const w = makeWorld({ channels: ["push"] });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect([...w.pushOutcome.values()]).toEqual(["sent", "sent"]);
    expect(r.push.sent).toBe(2);
    expect(w.progress).toEqual([{ sent: 2, failed: 0, skipped: 0 }]);
  });
  it("dispatch-push-quiet-hours-skips-and-does-not-retry", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.behaviour.push = () => refusal("quiet_hours");
    await dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false });
    await dispatchAdminMessage(w.deps, "m1", { finishWhenDone: false });
    expect(w.pushOutcome.get("u1")).toBe("skipped_quiet_hours");
    expect(w.log.pushRequests).toHaveLength(1);
  });
  it("dispatch-push-admin-budget-skips-cap", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.behaviour.push = () => refusal("budget_cap");
    await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBe("skipped_cap");
  });
  it("dispatch-push-no-device-skips-inactive", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1", "u2"] });
    w.behaviour.push = (req) => (req.userId === "u1" ? emptyPush({ devices: 0, sent: 0 }) : refusal("device_unavailable"));
    await dispatchAdminMessage(w.deps, "m1");
    expect([...w.pushOutcome.values()]).toEqual(["skipped_inactive", "skipped_inactive"]);
  });
  it("a push that fails for every device counts failed, not skipped", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.behaviour.push = () => emptyPush({ sent: 0, released: 1 });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBe("failed");
    expect(r.push.failed).toBe(1);
  });
  it("an already-claimed person is held: no outcome written, left queued, never retried inside the run", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.behaviour.push = () => refusal("already_claimed");
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBeNull();
    expect(r.push.held).toBe(1);
    expect(r.finished).toBe(false);
  });
  it("a person who switched push off, or has no preference row, is skipped_opted_out and never sent to", async () => {
    const w = makeWorld({ channels: ["push"], users: ["off", "norow"], prefs: { off: { pushEnabled: false, pushPromotions: true, emailPromotions: true }, norow: undefined } });
    await dispatchAdminMessage(w.deps, "m1");
    expect([...w.pushOutcome.values()]).toEqual(["skipped_opted_out", "skipped_opted_out"]);
    expect(w.log.pushRequests).toHaveLength(0);
  });
  it("a promotion needs push_promotions", async () => {
    const w = makeWorld({ channels: ["push"], kind: "promotion", users: ["u1"], prefs: { u1: { pushEnabled: true, pushPromotions: false, emailPromotions: true } } });
    await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBe("skipped_opted_out");
  });
  it("dispatch-push-kill-switch-sends-nothing: the sender's kill/flag skip stops the run and leaves everyone queued", async () => {
    const w = makeWorld({ channels: ["push"] });
    w.behaviour.push = () => emptyPush({ skipped: "kill", sent: 0, devices: 0 });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("stopped_flag");
    expect([...w.pushOutcome.values()]).toEqual([null, null]);
    expect(w.log.finishes).toBe(0);
  });
  it("dispatch-push-flag-off-midway-stops-and-keeps-queued", async () => {
    const users = Array.from({ length: DISPATCH_BATCH_SIZE + 5 }, (_, i) => `u${i}`);
    const w = makeWorld({ channels: ["push"], users });
    w.behaviour.afterPush = (u) => {
      if (u === "u0") w.flagsOff.add("admin_messaging");
    };
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("stopped_flag");
    expect(r.push.sent).toBe(DISPATCH_BATCH_SIZE);
    expect(r.remainingPush).toBe(5);
    expect(w.log.finishes).toBe(0);
  });
  it("a 401 or 403 from the push service stops the run: that person failed, the rest stay queued", async () => {
    const w = makeWorld({ channels: ["push"] });
    w.behaviour.push = () => emptyPush({ sent: 0, stopped: true });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("stopped_push_key");
    expect([...w.pushOutcome.values()]).toEqual(["failed", null]);
  });
});

describe("flags", () => {
  it("dispatch-flags-reread-per-batch", async () => {
    const users = Array.from({ length: DISPATCH_BATCH_SIZE * 2 + 1 }, (_, i) => `u${i}`);
    const w = makeWorld({ channels: ["push"], users });
    await dispatchAdminMessage(w.deps, "m1");
    expect(w.log.flagReads).toBeGreaterThanOrEqual(3 * 2);
  });
  it("a promotion also needs admin_promotions; an unreadable flag is off", async () => {
    const w = makeWorld({ channels: ["inapp"], kind: "promotion", flagsOff: ["admin_promotions"] });
    expect((await dispatchAdminMessage(w.deps, "m1")).status).toBe("stopped_flag");
    expect(w.inbox).toHaveLength(0);
    const v = makeWorld({ channels: ["inapp"] });
    v.deps.flags = async () => {
      throw new Error("unreadable");
    };
    expect((await dispatchAdminMessage(v.deps, "m1")).status).toBe("stopped_flag");
    expect(v.inbox).toHaveLength(0);
  });
  it("the time budget stops new batches and leaves the rest for Continue", async () => {
    const users = Array.from({ length: DISPATCH_BATCH_SIZE + 1 }, (_, i) => `u${i}`);
    const w = makeWorld({ channels: ["push"], users });
    w.behaviour.afterPush = () => w.advance(10_000);
    const r = await dispatchAdminMessage(w.deps, "m1", { budgetMs: 60_000 });
    expect(r.status).toBe("budget_reached");
    // Ten seconds per person against a sixty second budget: six people are reached (the check is per person, so it stops mid-batch), the other twenty stay queued.
    expect(r.push.sent).toBe(6);
    expect(r.remainingPush).toBe(DISPATCH_BATCH_SIZE + 1 - 6);
    expect(r.finished).toBe(false);
  });
});

describe("finish", () => {
  it("dispatch-mixed-channels-finishes-once-after-all-settle", async () => {
    const w = makeWorld({ channels: ["inapp", "push"] });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.finished).toBe(true);
    expect(w.log.finishes).toBe(1);
  });
  it("with an email channel the dispatcher leaves finishing to the email runner", async () => {
    const w = makeWorld({ channels: ["inapp", "email"] });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("settled");
    expect(w.log.finishes).toBe(0);
  });
  it("dispatch-partial-failure-still-finishes-with-counts", async () => {
    const w = makeWorld({ channels: ["inapp", "push"], users: ["u1", "u2"] });
    w.behaviour.inboxFails = true;
    w.behaviour.push = (req) => (req.userId === "u1" ? emptyPush({ sent: 0, released: 1 }) : emptyPush());
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.finished).toBe(true);
    expect(r.inapp.failed).toBe(2);
    expect(r.push).toMatchObject({ sent: 1, failed: 1 });
  });
  it("dispatch-overlap-two-runs-finish-once", async () => {
    const w = makeWorld({ channels: ["inapp"] });
    await Promise.all([dispatchAdminMessage(w.deps, "m1"), dispatchAdminMessage(w.deps, "m1")]);
    expect(w.log.finishes).toBe(1);
    expect(w.inbox).toHaveLength(2);
  });
  it("a message that is not sending is left alone", async () => {
    const w = makeWorld({ channels: ["inapp"] });
    w.message.status = "paused_email_cap";
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("not_sending");
    expect(w.inbox).toHaveLength(0);
  });
  it("dispatch-only-me-inapp-and-push-end-to-end (the 22 Nov case)", async () => {
    const w = makeWorld({ channels: ["inapp", "push"], users: ["author"] });
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox).toEqual([{ user: "author", title: "Title" }]);
    expect(w.pushOutcome.get("author")).toBe("sent");
    expect(r).toMatchObject({ status: "finished", finished: true });
    expect(w.message.status).toBe("sent");
  });
});

describe("held claims and STALE_CLAIM_MS", () => {
  it("is fifteen minutes", () => expect(STALE_CLAIM_MS).toBe(15 * 60_000));
  it("a held claim at 14:59 blocks finish", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1"] });
    w.addOpenClaim("u1", "inapp", STALE_CLAIM_MS - 1000);
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("held_open_claims");
    expect(w.log.finishes).toBe(0);
  });
  it("a held claim at 15:01 does not block finish, counts failed, and is reported as outcome unknown", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1"] });
    w.addOpenClaim("u1", "inapp", STALE_CLAIM_MS + 1000);
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r).toMatchObject({ finished: true, outcomeUnknown: 1 });
    expect(w.progress).toContainEqual({ sent: 0, failed: 1, skipped: 0 });
  });
  it("a stale claim is never released", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.addOpenClaim("u1", "push", STALE_CLAIM_MS + 1000);
    await dispatchAdminMessage(w.deps, "m1");
    expect(w.log.releases).toEqual([]);
    expect(w.ledger[0].released).toBe(false);
  });
});

describe("review fixes", () => {
  it("a held PUSH claim at 14:59 stays held and blocks finish: the person stays queued, no outcome, nothing counted", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1", "u2"] });
    w.ledgerAwarePush();
    w.addOpenClaim("u1", "push", STALE_CLAIM_MS - 1000);
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r.status).toBe("held_open_claims");
    expect(w.pushOutcome.get("u1")).toBeNull();
    expect(w.pushOutcome.get("u2")).toBe("sent");
    expect(r.push.held).toBe(1);
    expect(r.outcomeUnknown).toBe(0);
    expect(w.log.finishes).toBe(0);
  });
  it("a held PUSH claim at 15:01 gets outcome failed, counts once as outcome unknown (not again at finish), and the message finishes", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1", "u2"] });
    w.ledgerAwarePush();
    w.addOpenClaim("u1", "push", STALE_CLAIM_MS + 1000);
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBe("failed");
    expect(r).toMatchObject({ finished: true, status: "finished", outcomeUnknown: 1 });
    expect(w.progress).toEqual([{ sent: 1, failed: 1, skipped: 0 }]);
    expect(w.log.releases).toEqual([]);
  });
  it("a held push claim, once it turns stale, is resolved by the next run (Continue) and the message then finishes", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.ledgerAwarePush();
    w.addOpenClaim("u1", "push", STALE_CLAIM_MS - 1000);
    expect((await dispatchAdminMessage(w.deps, "m1")).status).toBe("held_open_claims");
    w.advance(2000);
    const again = await dispatchAdminMessage(w.deps, "m1");
    expect(again).toMatchObject({ finished: true, outcomeUnknown: 1 });
    expect(w.pushOutcome.get("u1")).toBe("failed");
  });
  it("the budget is checked before every person in the push loop, not only between batches", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1", "u2", "u3", "u4", "u5"] });
    w.behaviour.afterPush = () => w.advance(30_000);
    const r = await dispatchAdminMessage(w.deps, "m1", { budgetMs: 60_000 });
    expect(w.log.pushRequests.map((q) => q.userId)).toEqual(["u1", "u2"]);
    expect(r.status).toBe("budget_reached");
    expect(r.remainingPush).toBe(3);
    expect(r.push.sent).toBe(2);
    expect([...w.pushOutcome.values()]).toEqual(["sent", "sent", null, null, null]);
    expect(w.log.finishes).toBe(0);
  });
  it("the budget is checked before every person in-app too", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1", "u2", "u3"] });
    w.behaviour.onWrite = () => w.advance(40_000);
    const r = await dispatchAdminMessage(w.deps, "m1", { budgetMs: 60_000 });
    expect(w.inbox).toHaveLength(2);
    expect(r.status).toBe("budget_reached");
  });
  it("a claim call that throws is not counted in progress and leaves the person queued: Continue twice leaves the counts unchanged", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1", "u2"] });
    w.behaviour.claimThrows = true;
    const first = await dispatchAdminMessage(w.deps, "m1");
    const second = await dispatchAdminMessage(w.deps, "m1");
    expect(w.progress).toEqual([]);
    expect(first.inapp).toEqual({ sent: 0, failed: 0, skipped: 0, held: 0 });
    expect(second.inapp).toEqual(first.inapp);
    expect(second.remainingInapp).toBe(2);
    expect(w.log.finishes).toBe(0);
    w.behaviour.claimThrows = false;
    const third = await dispatchAdminMessage(w.deps, "m1");
    expect(third).toMatchObject({ finished: true });
    expect(w.inbox).toHaveLength(2);
  });
  it("a push delivery that throws is left queued and not counted", async () => {
    const w = makeWorld({ channels: ["push"], users: ["u1"] });
    w.behaviour.push = () => {
      throw new Error("boom");
    };
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(w.pushOutcome.get("u1")).toBeNull();
    expect(w.progress).toEqual([]);
    expect(r.push.failed).toBe(0);
  });
});

describe("reads cut at the database's row cap (max_rows 1000)", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `u${String(i).padStart(4, "0")}`);
  it("in-app, audience 1500: the first run reaches 1000 and does not finish; the second reaches the rest and finishes once", async () => {
    const w = makeWorld({ channels: ["inapp"], users: many(1500), cap: QUEUE_READ_CAP });
    const first = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox).toHaveLength(1000);
    expect(first).toMatchObject({ status: "budget_reached", finished: false, remainingInapp: 500 });
    expect(w.log.finishes).toBe(0);
    const second = await dispatchAdminMessage(w.deps, "m1");
    expect(w.inbox).toHaveLength(1500);
    expect(second).toMatchObject({ status: "finished", finished: true });
    expect(w.log.finishes).toBe(1);
  });
  it("push, audience 1500: the same, 1000 then the rest, finishing once", async () => {
    const w = makeWorld({ channels: ["push"], users: many(1500), cap: QUEUE_READ_CAP });
    const first = await dispatchAdminMessage(w.deps, "m1", { budgetMs: 10 ** 9 });
    expect(first.push.sent).toBe(1000);
    expect(first).toMatchObject({ status: "budget_reached", finished: false });
    expect(w.log.finishes).toBe(0);
    const second = await dispatchAdminMessage(w.deps, "m1", { budgetMs: 10 ** 9 });
    expect(second.push.sent).toBe(500);
    expect(second.finished).toBe(true);
    expect(w.log.finishes).toBe(1);
  });
  it("an audience of exactly 1000 is also not reported settled on a read that returns exactly the cap: it finishes on the next run", async () => {
    const w = makeWorld({ channels: ["inapp"], users: many(1000), cap: QUEUE_READ_CAP });
    const first = await dispatchAdminMessage(w.deps, "m1");
    expect(first).toMatchObject({ status: "budget_reached", finished: false });
    expect(w.inbox).toHaveLength(1000);
    const second = await dispatchAdminMessage(w.deps, "m1");
    expect(second.finished).toBe(true);
    expect(w.inbox).toHaveLength(1000);
  });
  it("an open-claims read that was cut means more claims may exist: never settled, never finished", async () => {
    const w = makeWorld({ channels: ["inapp"], users: ["u1"] });
    w.behaviour.openClaimsTruncated = true;
    const r = await dispatchAdminMessage(w.deps, "m1");
    expect(r).toMatchObject({ status: "budget_reached", finished: false });
    expect(w.log.finishes).toBe(0);
    w.behaviour.openClaimsTruncated = false;
    expect((await dispatchAdminMessage(w.deps, "m1")).finished).toBe(true);
  });
});
