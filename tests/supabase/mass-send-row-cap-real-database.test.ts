/**
 * ROW-CAP-REAL-DB-TEST-1: the REAL email store (supabase-ports) against the REAL database, with an audience one past the database's row cap (max_rows = 1000).
 *
 * The sibling file mass-send-row-cap.test.ts proves the paging logic over a table double. This one proves the same thing where the cap is real: 1001 recipients, one read
 * would return 1000, and the store must hand back all 1001 distinct ids and count them exactly. Nothing is sent: no provider, no ledger, no flag; only the two reads and the
 * outcome write of the store are exercised.
 *
 * SEED AND CLEAN-UP RUN AS THE DATABASE OWNER. Migration 0273 (F3) takes INSERT, UPDATE and DELETE on admin_messages and admin_message_recipients away from service_role (only the
 * recipients' two outcome columns stay updatable; SELECT stays), by design, and nothing is granted back. So the message and its recipient rows are written and removed with set-based
 * SQL through the guarded local-database helper (tests/supabase/migration-0265-local-db.ts: loopback host only, the stack's own container only), the same way the 0265 tests do. The
 * reads under test still go through emailSendStoreFromClient(admin), i.e. as service_role, exactly as production reads.
 *
 * Recipients need 1001 distinct profile ids. Profiles older than an hour are borrowed (read only; no file deletes them), and any shortfall is made up with accounts this run creates
 * in SQL under a unique tag and deletes again. A fresh per-job database has few old profiles, so on CI most of the audience is made this way. No test in the repository asserts a
 * global profile count (checked), and every recipient assertion elsewhere is scoped to its own message id. Like every database test, this file FAILS rather than skips when the
 * local database is unreachable, and a failed clean-up fails the file (the message, its events and recipients are removed with removeAuditRowsAsOwner).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin } from "../support/auth";
import { removeAuditRowsAsOwner, requireN1Db, runN1Sql } from "./migration-0265-local-db";
import { emailSendStoreFromClient } from "@/lib/notifications/admin-messages/supabase-ports";

const T = randomUUID().replace(/-/g, "").slice(0, 8);
const AUDIENCE = 1001;
const messageId = randomUUID();
const EMAIL_TAG = `rowcap-${T}-`;
let seeded: string[] = [];
let seedMs = 0;

function sql(label: string, script: string): string {
  const r = runN1Sql(script);
  if (!r.ok) throw new Error(`${label}: ${r.stderr.split("\n").find((l) => /ERROR/.test(l)) ?? "sql failed"}`);
  return r.stdout;
}

beforeAll(() => {
  requireN1Db();
  const t0 = Date.now();
  sql(
    "seed",
    `
begin;
create temporary table rowcap_ids on commit drop as
  select id from public.profiles where created_at < now() - interval '1 hour' order by id limit ${AUDIENCE};
insert into auth.users (id, email, instance_id, aud, role)
  select gen_random_uuid(), '${EMAIL_TAG}' || g || '@example.test', '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated'
  from generate_series(1, ${AUDIENCE} - (select count(*) from rowcap_ids)) g;
insert into public.admin_messages (id, created_by, created_by_email, kind, title, body, channels, segment_key, status, audience_count)
  values ('${messageId}'::uuid, null, 'row-cap-${T}@talentrah.test', 'service_announcement', 'Row cap ${T}', 'Row cap test.', array['email'], 'self_test', 'draft', ${AUDIENCE});
insert into public.admin_message_recipients (message_id, user_id, to_email)
  select '${messageId}'::uuid, id, true from rowcap_ids
  union all
  select '${messageId}'::uuid, u.id, true from auth.users u where u.email like '${EMAIL_TAG}%';
commit;
`,
  );
  seeded = sql("read back", `select user_id from public.admin_message_recipients where message_id = '${messageId}' order by user_id;`).split("\n").map((l) => l.trim()).filter(Boolean);
  seedMs = Date.now() - t0;
  console.info(`[row-cap-real-db] seeded ${seeded.length} recipients in ${seedMs} ms`);
  if (new Set(seeded).size !== AUDIENCE || seeded.length !== AUDIENCE) throw new Error(`seed: wanted ${AUDIENCE} distinct recipients, have ${seeded.length} (${new Set(seeded).size} distinct)`);
}, 300_000);

afterAll(() => {
  // The message, its events and its recipients go through the shared owner helper (as the 0265 tests do); the accounts this run made go in a statement of their own after it.
  removeAuditRowsAsOwner([messageId]);
  sql("teardown users", `delete from auth.users where email like '${EMAIL_TAG}%';`);
  const left = sql(
    "teardown check",
    `select (select count(*) from public.admin_messages where id = '${messageId}') + (select count(*) from public.admin_message_events where message_id = '${messageId}') + (select count(*) from public.admin_message_recipients where message_id = '${messageId}') + (select count(*) from auth.users where email like '${EMAIL_TAG}%');`,
  ).trim();
  if (left !== "0") throw new Error(`teardown: ${left} rows of this file's own are still there`);
}, 300_000);

describe("the real store reads past the database's row cap", () => {
  it("1001 queued recipients come back as 1001 distinct ids, in order, with none lost at the page boundary", async () => {
    const ids = await emailSendStoreFromClient(admin).queuedEmailRecipientIds(messageId);
    expect(ids.length).toBe(AUDIENCE);
    expect(new Set(ids).size).toBe(AUDIENCE);
    expect([...ids].sort()).toEqual(seeded);
    expect(ids).toEqual([...ids].sort());
  });

  it("emailRecipientCounts says 1001 expected and none settled, then follows the outcomes as they are written", async () => {
    const store = emailSendStoreFromClient(admin);
    expect(store.emailRecipientCounts).toBeDefined();
    expect(await store.emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: 0 });

    await store.setEmailOutcome(messageId, seeded.slice(0, 300), "sent");
    expect(await store.emailRecipientCounts!(messageId)).toEqual({ expected: AUDIENCE, settled: 300 });
    // a resumed run: 300 settled, so 701 are still queued, and 300 + 701 is the whole audience (the guard's equation)
    expect((await store.queuedEmailRecipientIds(messageId)).length).toBe(AUDIENCE - 300);
  });
});
