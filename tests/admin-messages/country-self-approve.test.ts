/**
 * A message aimed at a LIST of countries goes through the same compose path as every other audience, so the self-approve flag (admin_messaging_self_approve) treats it exactly the same way:
 *   flag ON, not a promotion  -> the create function gets p_requires_approval: false (one operator may send; the database still raises the requirement over 100 people);
 *   flag OFF (or absent, or unreadable) -> the create function gets exactly the arguments it always got: no p_requires_approval key at all, and the message needs a second approver;
 *   a promotion -> never skips the second approver, whatever the flag says;
 *   an invalid country list is refused before the create function is reached, flag on or off.
 * Written when the country PR was rebased onto the self-approve PR (4b): the two touched the same compose path.
 */
import { describe, expect, it } from "vitest";
import { createMessagingService } from "@/lib/admin/messages/service";
import type { ComposeInput } from "@/lib/admin/messages/service";
import { MessagingError } from "@/lib/admin/messages/errors";
import { COMPOSE, creator, makeWorld } from "./support";

const ON = { master: true, adminMessaging: true, adminPromotions: true, adminEmail: true, adminMessagingSelfApprove: true } as const;
const OFF = { ...ON, adminMessagingSelfApprove: false };
const COUNTRIES = ["Nigeria", "No country set", "Other"];
const COUNTRY_INAPP: ComposeInput = { ...COMPOSE, channels: ["inapp"], segmentKey: "country", segmentParams: { countries: COUNTRIES } };
const COUNTRY_PROMO: ComposeInput = { ...COUNTRY_INAPP, kind: "promotion", consentLine: "You asked for offers." };

function build(flags: Parameters<typeof makeWorld>[0], flagReader?: (key: string) => Promise<boolean>) {
  const world = makeWorld(flags);
  const created: Array<Record<string, unknown>> = [];
  const rpcs = { ...world.rpcs, createAdminMessage: (a: Parameters<typeof world.rpcs.createAdminMessage>[0]) => (created.push({ ...a }), world.rpcs.createAdminMessage(a)) };
  const service = createMessagingService({ rpcs, reads: world.reads, flags: (flagReader as never) ?? world.flagReader, now: () => world.backend.now() });
  return { ...world, service, created };
}
const row = (w: ReturnType<typeof build>, id: string) => w.backend.messages.find((m) => m.id === id)!;

describe("a country-audience message with the self-approve flag ON", () => {
  it("is created without a second approver (p_requires_approval false) and keeps its country list exactly", async () => {
    const w = build(ON);
    const id = await w.service.compose(creator(), COUNTRY_INAPP);
    expect(w.created).toHaveLength(1);
    expect(w.created[0].p_requires_approval).toBe(false);
    expect(w.created[0].p_segment_key).toBe("country");
    expect(w.created[0].p_segment_params).toEqual({ countries: COUNTRIES });
    expect(row(w, id).requires_approval).toBe(false);
  });

  it("a promotion aimed at countries still needs its second approver: no approval argument at all", async () => {
    const w = build(ON);
    const id = await w.service.compose(creator(), COUNTRY_PROMO);
    expect("p_requires_approval" in w.created[0]).toBe(false);
    expect(row(w, id).requires_approval).toBe(true);
  });
});

describe("a country-audience message with the self-approve flag OFF gets the old arguments", () => {
  const OLD_ARGUMENTS = (adminId: string) => ({
    p_actor: adminId,
    p_kind: COMPOSE.kind,
    p_title: COMPOSE.title,
    p_body: COMPOSE.body,
    p_link_path: COMPOSE.linkPath,
    p_channels: ["inapp"],
    p_segment_key: "country",
    p_segment_params: { countries: COUNTRIES },
    p_consent_line: COMPOSE.consentLine,
  });

  it("exactly the arguments the create function always got: no p_requires_approval key, and the message needs approval", async () => {
    const w = build(OFF);
    const id = await w.service.compose(creator(), COUNTRY_INAPP);
    expect(w.created[0]).toEqual(OLD_ARGUMENTS(creator().adminId));
    expect(Object.keys(w.created[0])).not.toContain("p_requires_approval");
    expect(row(w, id).requires_approval).toBe(true);
  });

  it("an absent flag row and a flag that cannot be read both mean OFF", async () => {
    const absent = build({ master: true, adminMessaging: true, adminPromotions: true, adminEmail: true });
    await absent.service.compose(creator(), COUNTRY_INAPP);
    expect(absent.created[0]).toEqual(OLD_ARGUMENTS(creator().adminId));
    const broken = build(ON, async (key) => {
      if (key === "admin_messaging_self_approve") throw new Error("flag store down");
      return true;
    });
    await broken.service.compose(creator(), COUNTRY_INAPP);
    expect(broken.created[0]).toEqual(OLD_ARGUMENTS(creator().adminId));
  });
});

describe("the country list is checked on the same path, before the database, flag on or off", () => {
  const refused: Array<[string, ComposeInput]> = [
    ["an unknown country", { ...COUNTRY_INAPP, segmentParams: { countries: ["Atlantis"] } }],
    ["an empty list", { ...COUNTRY_INAPP, segmentParams: { countries: [] } }],
    ["the same country twice", { ...COUNTRY_INAPP, segmentParams: { countries: ["Nigeria", "Nigeria"] } }],
    ["the old single key for a new message", { ...COUNTRY_INAPP, segmentParams: { country: "Nigeria" } }],
  ];
  for (const [flagName, flags] of [["ON", ON], ["OFF", OFF]] as const) {
    it.each(refused)(`flag ${flagName}: %s is refused and the create function is never called`, async (_name, input) => {
      const w = build(flags);
      await expect(w.service.compose(creator(), input)).rejects.toBeInstanceOf(MessagingError);
      expect(w.created).toEqual([]);
    });
  }
});
