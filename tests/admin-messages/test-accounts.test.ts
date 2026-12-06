/**
 * TEST-ACCOUNTS-AUDIENCE-1. The audience key `test_accounts` reaches ONLY the accounts on the owner's list (table admin_test_accounts, at most 5, written only by owner-run SQL), for
 * owner-run tests. The in-memory database stands in for the real one; the real database's half (grants, the trigger under six rows and two racing sessions, the resolver in SQL) is the
 * real-database test file that S5 writes (see the report).
 *
 * The decision that matters: the QA filter is NOT exempted. A QA-flagged account on the list is excluded, like every other QA account. Nothing here, and nothing in migration 0285, relaxes it.
 */
import { describe, expect, it } from "vitest";
import { createMessagingService, validateCompose, type ComposeInput } from "@/lib/admin/messages/service";
import { MessagingError } from "@/lib/admin/messages/errors";
import { runEmailSend } from "@/lib/notifications/admin-messages/run-email";
import { COMPOSE, CREATOR, creator, makeWorld } from "./support";
import { APPROVER as EMAIL_APPROVER, CREATOR as EMAIL_CREATOR, makeWorld as makeEmailWorld, uuid } from "../email/mass-send-support";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const TEST: ComposeInput = { ...COMPOSE, channels: ["inapp"], segmentKey: "test_accounts", segmentParams: {} };

function world(people = 8) {
  const w = makeWorld();
  for (let i = 1; i <= people; i++) w.backend.addPerson({ id: id(i) });
  const service = createMessagingService({ rpcs: w.rpcs, reads: w.reads, flags: w.flagReader, now: () => w.backend.now() });
  return { ...w, service };
}
const resolve = (w: ReturnType<typeof world>, params: Record<string, unknown> = {}) =>
  w.backend.resolveAdminSegment({ p_actor: CREATOR, p_key: "test_accounts", p_params: params as never });

describe("the resolver reaches only the list", () => {
  it("returns exactly the listed people, in id order, and nobody else", async () => {
    const w = world();
    w.backend.addTestAccount(id(5));
    w.backend.addTestAccount(id(2));
    expect(await resolve(w)).toEqual([id(2), id(5)]);
  });

  it("an empty list resolves to nobody", async () => {
    expect(await resolve(world())).toEqual([]);
  });

  it("a QA-flagged account on the list is EXCLUDED: the QA filter is kept for this audience as for every other", async () => {
    const w = world();
    w.backend.person(id(3))!.isQa = true;
    w.backend.addTestAccount(id(3));
    w.backend.addTestAccount(id(4));
    expect(await resolve(w)).toEqual([id(4)]);
  });

  it("a QA-flagged account that is NOT on the list is excluded too, and a listed account that asked to be deleted is excluded", async () => {
    const w = world();
    w.backend.person(id(6))!.isQa = true;
    w.backend.addTestAccount(id(7));
    w.backend.requestDeletion(id(7));
    expect(await resolve(w)).toEqual([]);
  });

  it("the other audiences still leave out a QA account and never reach the list as such", async () => {
    const w = world();
    w.backend.person(id(1))!.isQa = true;
    w.backend.addTestAccount(id(2));
    const everyone = await w.backend.resolveAdminSegment({ p_actor: CREATOR, p_key: "everyone", p_params: {} });
    expect(everyone).not.toContain(id(1));
    expect(everyone).toContain(id(2));
  });
});

describe("no parameter can steer it", () => {
  it.each([
    ["days", { days: 30 }],
    ["since", { since: "2026-01-01" }],
    ["country", { country: "Nigeria" }],
    ["countries", { countries: ["Nigeria"] }],
    ["a list of ids", { ids: [id(1)] }],
    ["an unknown key", { anything: true }],
  ])("the database function refuses %s (22023)", async (_name, params) => {
    await expect(resolve(world(), params)).rejects.toThrow();
  });

  it.each([{ days: 30 }, { country: "Nigeria" }, { countries: ["Ghana"] }, { ids: [id(1)] }])("the service refuses a message that carries %j", (segmentParams) => {
    expect(() => validateCompose({ ...TEST, segmentParams: segmentParams as never })).toThrow(MessagingError);
  });

  it("the service accepts it with no parameter at all (and with an explicit empty object)", () => {
    expect(() => validateCompose(TEST)).not.toThrow();
    expect(() => validateCompose({ ...TEST, segmentParams: undefined as never })).not.toThrow();
  });
});

describe("the list holds at most five (the in-memory model of the trigger)", () => {
  it("a sixth is refused and the five stay", () => {
    const w = world();
    for (let i = 1; i <= 5; i++) w.backend.addTestAccount(id(i));
    expect(() => w.backend.addTestAccount(id(6))).toThrow(/at most 5/);
    expect(w.backend.testAccountIds()).toEqual([id(1), id(2), id(3), id(4), id(5)]);
  });

  it("a person who does not exist cannot be listed (the foreign key), and listing twice is refused (the primary key)", () => {
    const w = world();
    expect(() => w.backend.addTestAccount(id(99))).toThrow();
    w.backend.addTestAccount(id(1));
    expect(() => w.backend.addTestAccount(id(1))).toThrow();
  });

  it("deleting an account removes it from the list and frees the slot (on delete cascade)", () => {
    const w = world();
    for (let i = 1; i <= 5; i++) w.backend.addTestAccount(id(i));
    w.backend.deleteUser(id(3));
    expect(w.backend.testAccountIds()).not.toContain(id(3));
    w.backend.addTestAccount(id(6));
    expect(w.backend.testAccountIds()).toHaveLength(5);
  });
});

describe("Prepare", () => {
  it("freezes the list as it is at that moment: a later change to the list does not change a prepared message", async () => {
    const w = world();
    w.backend.addTestAccount(id(1));
    const messageId = await w.service.compose(creator(), TEST);
    expect(await w.service.prepare(creator(), messageId)).toBe(1);
    w.backend.addTestAccount(id(2));
    expect(w.backend.recipients.filter((r) => r.message_id === messageId).map((r) => r.user_id)).toEqual([id(1)]);
  });

  it("an EMPTY list is not refused: Prepare freezes an audience of 0 (audience_count 0, status prepared, no recipient rows) and returns 0", async () => {
    const w = world();
    const messageId = await w.service.compose(creator(), TEST);
    expect(await w.service.prepare(creator(), messageId)).toBe(0);
    const row = w.backend.messages.find((m) => m.id === messageId)!;
    expect(row.status).toBe("prepared");
    expect(row.audience_count).toBe(0);
    expect(w.backend.recipients.filter((r) => r.message_id === messageId)).toHaveLength(0);
  });
});

/** An email-only message to the list, started, in the email runner's fake world. */
async function startedTestMessage(w: ReturnType<typeof makeEmailWorld>) {
  const row = w.backend.addDraftMessage({ createdBy: EMAIL_CREATOR, kind: "service_announcement", channels: ["email"], consentLine: null, title: "Platform notice", body: "A test.", segmentKey: "test_accounts" });
  await w.backend.prepareAdminMessage({ p_message: row.id, p_actor: EMAIL_CREATOR, p_max_audience: 500 });
  await w.backend.submitAdminMessage({ p_message: row.id, p_actor: EMAIL_CREATOR });
  await w.backend.approveAdminMessage({ p_message: row.id, p_actor: EMAIL_APPROVER, p_kind_confirmed: "service_announcement" });
  await w.backend.startAdminMessageSend({ p_message: row.id, p_actor: EMAIL_CREATOR });
  return row;
}

describe("a send to the list, through the email runner", () => {
  it("an EMPTY list sends nothing: the run finishes with 0 sent and the provider is never asked to send", async () => {
    const w = makeEmailWorld({ people: 5 });
    const row = await startedTestMessage(w);
    const result = await runEmailSend(w.deps, row.id);
    expect(result.sent).toBe(0);
    expect(result.status).toBe("finished");
    expect(w.fake.requests).toHaveLength(0);
    expect(w.sentAddresses()).toEqual([]);
  });

  it("only the listed people get the email, and only after the usual gates: a person who is unconfirmed or opted out is dropped at send, not mailed", async () => {
    const w = makeEmailWorld({ people: 5 });
    w.backend.addTestAccount(uuid(1));
    w.backend.addTestAccount(uuid(2));
    w.backend.addTestAccount(uuid(3));
    w.backend.person(uuid(2))!.emailConfirmed = false;
    w.backend.person(uuid(3))!.prefs.email_announcements = false;
    const row = await startedTestMessage(w);
    const result = await runEmailSend(w.deps, row.id);
    expect(result.sent).toBe(1);
    expect(w.fake.requests.flatMap((r) => r.emails)).toHaveLength(1);
  });

  it("the claim function's 24-hour cap still binds this audience: a cap of 3 stops a list of 5 after 3 and pauses the message", async () => {
    const w = makeEmailWorld({ people: 5, cap: 3 });
    for (let i = 1; i <= 5; i++) w.backend.addTestAccount(uuid(i));
    const row = await startedTestMessage(w);
    const result = await runEmailSend(w.deps, row.id);
    expect(result.sent).toBe(3);
    expect(result.status).toBe("paused_email_cap");
  });

  it("with admin_email switched off nothing is sent to the list either", async () => {
    const w = makeEmailWorld({ people: 5 });
    w.backend.addTestAccount(uuid(1));
    const row = await startedTestMessage(w);
    w.setFlag("admin_email" as never, false);
    const result = await runEmailSend(w.deps, row.id);
    expect(result.sent).toBe(0);
    expect(result.status).toBe("stopped_flag");
  });
});
