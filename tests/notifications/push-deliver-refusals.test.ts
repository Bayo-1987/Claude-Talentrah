/**
 * The delivery summary reports WHY a claim was refused (quiet hours, the admin budget, no device, already claimed), so a caller that needs to map a refusal to an outcome does not have to guess. This change adds
 * the report and nothing else: the existing fields of the summary, and what every current caller observes, are exactly what they were.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ClaimNotificationResult, ClaimRefusal } from "@/lib/notifications/contract";
import { NOTIFICATION_FLAGS } from "@/lib/notifications/contract";
import { deliverPush, type DeliverDeps, type DeliverRequest } from "@/lib/notifications/push/deliver";
import { FakePushSender } from "@/lib/notifications/fakes/fake-push-sender";
import { makeTarget, recordingLog } from "./push-support";

const request: DeliverRequest = { userId: "00000000-0000-4000-8000-0000000000a1", kind: "admin_message", subject: "00000000-0000-4000-8000-0000000000b1", url: "/dashboard", badge: null };
const ZERO = { quiet_hours: 0, budget_cap: 0, device_unavailable: 0, already_claimed: 0 };

function run(over: { refusals?: ClaimRefusal[]; devices?: number; env?: { PWA_KILL?: string }; flags?: boolean; outcome?: "gone" | "our_key" } = {}) {
  const sender = new FakePushSender();
  if (over.outcome) sender.answerWith(over.outcome);
  const targets = Array.from({ length: over.devices ?? over.refusals?.length ?? 1 }, () => makeTarget());
  let n = 0;
  const deps: DeliverDeps = {
    env: over.env ?? {},
    flagOn: async (key) => (over.flags === false ? false : key === NOTIFICATION_FLAGS.master || key === NOTIFICATION_FLAGS.pushSender),
    isDeleting: async () => false,
    loadTargets: async () => targets,
    claim: async (): Promise<ClaimNotificationResult> => {
      const refused = over.refusals?.[n];
      n += 1;
      return refused ? { id: null, refused } : { id: `claim-${n}`, refused: null };
    },
    release: async () => undefined,
    markSent: async () => undefined,
    revokeDevice: async () => undefined,
    sender,
    log: recordingLog().log,
  };
  return { summary: deliverPush(deps, request), sender };
}

describe("the summary reports each claim refusal reason", () => {
  it.each(["quiet_hours", "budget_cap", "device_unavailable", "already_claimed"] as const)("%s is counted once under its own name, counted as suppressed, and nothing is sent", async (reason) => {
    const { summary, sender } = run({ refusals: [reason] });
    const s = await summary;
    expect(s.refusals).toEqual({ ...ZERO, [reason]: 1 });
    expect(s.suppressed).toBe(1);
    expect([s.sent, s.released, s.revoked, s.stopped]).toEqual([0, 0, 0, false]);
    expect(sender.sent).toHaveLength(0);
  });
  it("four devices refused for four different reasons: one of each, four suppressed", async () => {
    const s = await run({ refusals: ["quiet_hours", "budget_cap", "device_unavailable", "already_claimed"] }).summary;
    expect(s.refusals).toEqual({ quiet_hours: 1, budget_cap: 1, device_unavailable: 1, already_claimed: 1 });
    expect(s.suppressed).toBe(4);
  });
  it("the same reason on several devices adds up", async () => {
    const s = await run({ refusals: ["quiet_hours", "quiet_hours", "quiet_hours"] }).summary;
    expect(s.refusals).toEqual({ ...ZERO, quiet_hours: 3 });
    expect(s.suppressed).toBe(3);
  });
  it("a refusal that is not one of the four (the email limits) is only counted as suppressed", async () => {
    const s = await run({ refusals: ["cap_24h", "ceiling_month"] }).summary;
    expect(s.refusals).toEqual(ZERO);
    expect(s.suppressed).toBe(2);
  });
  it("a reason that is not one of the four is never counted under a name it merely inherits (constructor, toString, __proto__)", async () => {
    for (const hostile of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const s = await run({ refusals: [hostile as never] }).summary;
      expect(s.refusals, hostile).toEqual(ZERO);
      expect(Object.keys(s.refusals).sort(), hostile).toEqual(["already_claimed", "budget_cap", "device_unavailable", "quiet_hours"]);
      expect(s.suppressed, hostile).toBe(1);
    }
  });
  it("a delivery with no refusal reports all four at zero, and so does every early stop (kill switch, flags off)", async () => {
    expect((await run({}).summary).refusals).toEqual(ZERO);
    expect((await run({ env: { PWA_KILL: "1" } }).summary).refusals).toEqual(ZERO);
    expect((await run({ flags: false }).summary).refusals).toEqual(ZERO);
  });
});

describe("everything the summary reported before is unchanged", () => {
  const legacy = (s: Awaited<ReturnType<typeof run>["summary"]>) => ({ skipped: s.skipped, devices: s.devices, sent: s.sent, released: s.released, revoked: s.revoked, suppressed: s.suppressed, stopped: s.stopped });
  it("a send, a gone device, a stopped batch, a refusal, the kill switch and a closed flag each give exactly the old summary", async () => {
    expect(legacy(await run({}).summary)).toEqual({ skipped: null, devices: 1, sent: 1, released: 0, revoked: 0, suppressed: 0, stopped: false });
    expect(legacy(await run({ outcome: "gone" }).summary)).toEqual({ skipped: null, devices: 1, sent: 0, released: 1, revoked: 1, suppressed: 0, stopped: false });
    expect(legacy(await run({ outcome: "our_key" }).summary)).toEqual({ skipped: null, devices: 1, sent: 0, released: 1, revoked: 0, suppressed: 0, stopped: true });
    expect(legacy(await run({ refusals: ["quiet_hours"] }).summary)).toEqual({ skipped: null, devices: 1, sent: 0, released: 0, revoked: 0, suppressed: 1, stopped: false });
    expect(legacy(await run({ env: { PWA_KILL: "1" } }).summary)).toEqual({ skipped: "kill", devices: 0, sent: 0, released: 0, revoked: 0, suppressed: 0, stopped: false });
    expect(legacy(await run({ flags: false }).summary)).toEqual({ skipped: "flag_off", devices: 0, sent: 0, released: 0, revoked: 0, suppressed: 0, stopped: false });
  });
});

describe("the current callers do not depend on the summary's shape", () => {
  const ROOT = path.resolve(__dirname, "../..");
  const code = (p: string) => readFileSync(path.join(ROOT, p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  it("the only code that calls the delivery step is the wiring and the event gate, and neither reads a field of the summary", () => {
    const wiring = code("src/lib/notifications/push/wiring.ts");
    expect(wiring).toMatch(/return deliverPush\(createDeliverDeps\(\), request\);/);
    const gates = code("src/lib/notifications/new-applicant/push-gates.ts");
    expect(gates).toMatch(/await deps\.deliver\(/);
    expect(gates).not.toMatch(/\.(suppressed|sent|released|revoked|stopped|refusals)\b/);
  });
});
