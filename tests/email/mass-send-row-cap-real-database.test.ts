/**
 * ROW-CAP-REAL-DB-TEST-1: the REAL email store (supabase-ports) against the REAL database, with an audience one past the database's row cap (max_rows = 1000).
 *
 * The sibling file mass-send-row-cap.test.ts proves the paging logic over a table double. This one proves the same thing where the cap is real: 1001 recipients, one read
 * would return 1000, and the store must hand back all 1001 distinct ids and count them exactly. Nothing is sent: no provider, no ledger, no flag; only the two reads and the
 * outcome write of the store are exercised.
 *
 * Seed rules (as mass-send-real-database.test.ts): the local per-job stack only, never a hosted project; the suite's own setup refuses otherwise. Recipient rows reference
 * profiles, so 1001 existing profile ids are reused (they are only READ; the only rows written are this file's own message and its recipient rows), and any shortfall is made up
 * with throwaway accounts from the shared helper. Everything this file wrote is deleted at the end, and a failed delete fails the file.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { emailSendStoreFromClient } from "@/lib/notifications/admin-messages/supabase-ports";
import { adminMessageRecipientsTable, adminMessagesTable } from "@/lib/notifications/contract-db";

const T = randomUUID().slice(0, 8);
const AUDIENCE = 1001;
const created: string[] = [];
let messageId = "";
let seeded: string[] = [];

/**
 * Vitest runs the test files in parallel, and other files create and delete their own accounts (a deleted account takes its profile, and this file's recipient row with it).
 * So only profiles older than an hour are borrowed: seed accounts and pooled test identities, which no file deletes. Anything younger is left alone, and a shortfall is made up
 * with accounts this file creates and deletes itself.
 */
const SETTLED_BEFORE = () => new Date(Date.now() - 3600_000).toISOString();

async function existingProfileIds(want: number): Promise<string[]> {
  const out: string[] = [];
  const cutoff = SETTLED_BEFORE();
  // The database caps every read at 1000 rows, so even finding the profiles takes pages.
  for (let from = 0; out.length < want; from += 1000) {
    const { data, error } = await admin.from("profiles").select("id").lt("created_at", cutoff).order("id", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`profiles: ${error.message}`);
    const page = (data ?? []).map((row) => row.id);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out.slice(0, want);
}

beforeAll(async () => {
  const ids = await existingProfileIds(AUDIENCE);
  for (let i = 0; ids.length < AUDIENCE; i++) {
    const u = await createTestUser(`rc${T}${i}`);
    created.push(u.id);
    ids.push(u.id);
  }
  seeded = [...new Set(ids)].sort();
  if (seeded.length !== AUDIENCE) throw new Error(`seed: wanted ${AUDIENCE} distinct profiles, have ${seeded.length}`);

  const { data, error } = await adminMessagesTable(admin)
    .insert({ created_by: null, created_by_email: `row-cap-${T}@talentrah.test`, kind: "service_announcement", title: `Row cap ${T}`, body: "Row cap test.", channels: ["email"], segment_key: "self_test", status: "draft", audience_count: AUDIENCE })
    .select("id")
    .single();
  if (error || !data) throw new Error(`message: ${error?.message}`);
  messageId = (data as { id: string }).id;

  for (let i = 0; i < seeded.length; i += 250) {
    const { error: insertError } = await adminMessageRecipientsTable(admin).insert(seeded.slice(i, i + 250).map((user_id) => ({ message_id: messageId, user_id, to_email: true })));
    if (insertError) throw new Error(`recipients: ${insertError.message}`);
  }
}, 900_000);

afterAll(async () => {
  const errors: string[] = [];
  if (messageId) {
    const r = await adminMessageRecipientsTable(admin).delete().eq("message_id", messageId);
    if (r.error) errors.push(`recipients: ${r.error.message}`);
    const m = await adminMessagesTable(admin).delete().eq("id", messageId);
    if (m.error) errors.push(`message: ${m.error.message}`);
  }
  await deleteTestUsers(created);
  if (errors.length) throw new Error(`teardown: ${errors.join("; ")}`);
}, 900_000);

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
