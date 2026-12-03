/**
 * ROW-CAP-OUTCOME-REAL-DB-1: the OUTCOME-WRITE path of the real email store (supabase-ports) against the real database, with an audience of 1001.
 *
 * The sibling file mass-send-row-cap-real-database.test.ts covers the two reads. This one covers setEmailOutcome: the runner never sends more than 100 ids per call, and an earlier
 * attempt to settle 300 ids in ONE call failed in CI with "could not record the email outcomes" (cause unproven; the working hypothesis is the size of a 300-uuid .in() filter,
 * about 11 KB of URL).
 *
 * Seed and clean-up run as the database owner (0273 takes INSERT, UPDATE and DELETE on admin_messages and admin_message_recipients away from service_role, except the recipients'
 * outcome columns, which are what these tests write): the same pattern as the sibling file, through the guarded local helper. Like every database test it FAILS rather than skips when the
 * local database is unreachable, and a failed clean-up fails the file. No src, no migration, no flag: nothing is sent.
 *
 * Order matters and each test starts from a known state: the probe first, then 100 ids, then 300 in three calls of 100 and the rest, then 300 in one call, which must be all-or-nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin } from "../support/auth";
import { removeAuditRowsAsOwner, requireN1Db, runN1Sql } from "./migration-0265-local-db";
import { emailSendStoreFromClient } from "@/lib/notifications/admin-messages/supabase-ports";
import { adminMessageRecipientsTable } from "@/lib/notifications/contract-db";

const T = randomUUID().replace(/-/g, "").slice(0, 8);
const AUDIENCE = 1001;
const BATCH = 100;
const messageId = randomUUID();
const EMAIL_TAG = `outcome-${T}-`;
let seeded: string[] = [];

function sql(label: string, script: string): string {
  const r = runN1Sql(script);
  if (!r.ok) throw new Error(`${label}: ${r.stderr.split("\n").find((l) => /ERROR/.test(l)) ?? "sql failed"}`);
  return r.stdout;
}

/** Puts every outcome of this file's message back to "not yet settled", as the table owner, so each test starts from zero. */
function resetOutcomes(): void {
  sql("reset", `update public.admin_message_recipients set email_outcome = null where message_id = '${messageId}'::uuid;`);
}

const store = () => emailSendStoreFromClient(admin);
const batches = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) => ids.slice(i * BATCH, (i + 1) * BATCH));

beforeAll(() => {
  requireN1Db();
  const t0 = Date.now();
  sql(
    "seed",
    `
begin;
create temporary table outcome_ids on commit drop as
  select id from public.profiles where created_at < now() - interval '1 hour' order by id limit ${AUDIENCE};
insert into auth.users (id, email, instance_id, aud, role)
  select gen_random_uuid(), '${EMAIL_TAG}' || g || '@example.test', '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated'
  from generate_series(1, ${AUDIENCE} - (select count(*) from outcome_ids)) g;
insert into public.admin_messages (id, created_by, created_by_email, kind, title, body, channels, segment_key, status, audience_count)
  values ('${messageId}'::uuid, null, 'outcome-${T}@talentrah.test', 'service_announcement', 'Outcome ${T}', 'Outcome test.', array['email'], 'self_test', 'draft', ${AUDIENCE});
insert into public.admin_message_recipients (message_id, user_id, to_email)
  select '${messageId}'::uuid, id, true from outcome_ids
  union all
  select '${messageId}'::uuid, u.id, true from auth.users u where u.email like '${EMAIL_TAG}%';
commit;
`,
  );
  seeded = sql("read back", `select user_id from public.admin_message_recipients where message_id = '${messageId}'::uuid order by user_id;`).split("\n").map((l) => l.trim()).filter(Boolean);
  console.info(`[outcome-real-db] seeded ${seeded.length} recipients in ${Date.now() - t0} ms`);
  if (new Set(seeded).size !== AUDIENCE || seeded.length !== AUDIENCE) throw new Error(`seed: wanted ${AUDIENCE} distinct recipients, have ${seeded.length} (${new Set(seeded).size} distinct)`);
}, 300_000);

afterAll(() => {
  removeAuditRowsAsOwner([messageId]);
  sql("teardown users", `delete from auth.users where email like '${EMAIL_TAG}%';`);
  const left = sql(
    "teardown check",
    `select (select count(*) from public.admin_messages where id = '${messageId}'::uuid) + (select count(*) from public.admin_message_events where message_id = '${messageId}'::uuid) + (select count(*) from public.admin_message_recipients where message_id = '${messageId}'::uuid) + (select count(*) from auth.users where email like '${EMAIL_TAG}%');`,
  ).trim();
  if (left !== "0") throw new Error(`teardown: ${left} rows of this file's own are still there`);
}, 300_000);

describe("the real store's outcome write", () => {
  it("1. probe: one single-recipient update of email_outcome through the store's own client is accepted", async () => {
    const { error } = await adminMessageRecipientsTable(admin).update({ email_outcome: "sent" }).eq("message_id", messageId).eq("user_id", seeded[0]);
    // The failure text carries the error code and message only: no ids, no addresses.
    if (error) throw new Error(`probe refused: code=${error.code ?? "none"} message=${error.message}`);
    expect(await store().emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: 1 });
    resetOutcomes();
  });

  it("2. setEmailOutcome with exactly 100 ids: 100 settled, and the other 901 are still queued", async () => {
    resetOutcomes();
    const first = seeded.slice(0, BATCH);
    await store().setEmailOutcome(messageId, first, "sent");
    expect(await store().emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: BATCH });
    expect(await store().queuedEmailRecipientIds(messageId)).toEqual(seeded.slice(BATCH));
  });

  it("3. 300 ids in three calls of 100: 300 settled and 701 queued (the resumed-run case); the rest in batches of at most 100: none queued, 1001 settled", async () => {
    resetOutcomes();
    for (const b of batches(seeded.slice(0, 300))) await store().setEmailOutcome(messageId, b, "sent");
    expect(await store().emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: 300 });
    expect((await store().queuedEmailRecipientIds(messageId)).length).toBe(AUDIENCE - 300);
    for (const b of batches(seeded.slice(300))) await store().setEmailOutcome(messageId, b, "sent");
    expect(await store().queuedEmailRecipientIds(messageId)).toEqual([]);
    expect(await store().emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: AUDIENCE });
  });

  it("4. 300 ids in one call is all-or-nothing", async () => {
    resetOutcomes();
    let threw = false;
    try {
      await store().setEmailOutcome(messageId, seeded.slice(0, 300), "sent");
    } catch (e) {
      threw = true;
      expect((e as Error).message).toMatch(/could not record the email outcomes/);
    }
    // Either the call resolved and all 300 are settled, or it threw and none is: never a part.
    const { settled } = await store().emailRecipientCounts!(messageId);
    expect(settled, threw ? "the call threw, so none may be settled" : "the call resolved, so all 300 must be settled").toBe(threw ? 0 : 300);
    // Evidence only, code and message (cut to 200 characters), the same filter straight to the client. It runs after the check above because it may itself settle ids.
    const direct = await adminMessageRecipientsTable(admin).update({ email_outcome: "sent" }).eq("message_id", messageId).in("user_id", seeded.slice(0, 300));
    console.info(`[outcome-real-db] 300-id direct update: code=${direct.error?.code ?? "none"} message=${(direct.error?.message ?? "none").slice(0, 200)}`);
  });
});
