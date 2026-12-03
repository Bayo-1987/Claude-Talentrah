/**
 * LEDGER-REAL-DB-1: the REAL mass-email claim reader (emailClaimLedgerFromClient) against the REAL delivery ledger, windows and boundaries included.
 *
 * The reader counts a person's-worth of nothing: two head counts over notification_deliveries with the claim function's own predicates (migration 0265): channel email, kind
 * admin_message, released_at null; the 24-hour window is claimed_at > now - 24h (strict) and the month is claimed_at >= the first instant of the UTC month. Neither window has an UPPER
 * bound, so a row dated in the future WOULD be counted by the real claim function. This file therefore seeds rows dated in the YEAR 2000 only (the real claim function ignores them, and
 * so do the other mass-send tests), and reads at nowMs = 2000-06-15 12:00 UTC. Real rows are counted too (no upper bound), so the proof is a DELTA: reader before seeding, reader after.
 *
 * Seed and clean-up run as the database owner (0273 takes INSERT, UPDATE and DELETE on notification_deliveries away from service_role); the reads under test go through the same service-role
 * client the runner uses. The ledger's rows are removed with the replica-role helper style of removeAuditRowsAsOwner, only this file's own ids, and a leftover fails the file. Like every
 * database test it FAILS rather than skips when the local database is unreachable. No src, no migration, no flag, no email.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin } from "../support/auth";
import { requireN1Db, runN1Sql } from "./migration-0265-local-db";
import { emailClaimLedgerFromClient } from "@/lib/notifications/admin-messages/supabase-ports";

const T = randomUUID().replace(/-/g, "").slice(0, 8);
const EMAIL_TAG = `ledger-${T}-`;
const NOW_MS = Date.UTC(2000, 5, 15, 12);
const NOW_SQL = "'2000-06-15 12:00:00+00'::timestamptz";

type Row = { name: string; claimedAt: string; channel: "email" | "inapp"; kind: "admin_message" | "match_alert"; released: boolean; in24h: boolean; inMonth: boolean };
const ROWS: Row[] = [
  { name: "A", claimedAt: "2000-06-15 10:00:00+00", channel: "email", kind: "admin_message", released: false, in24h: true, inMonth: true },
  { name: "B", claimedAt: "2000-06-14 10:00:00+00", channel: "email", kind: "admin_message", released: false, in24h: false, inMonth: true },
  { name: "C", claimedAt: "2000-05-31 23:00:00+00", channel: "email", kind: "admin_message", released: false, in24h: false, inMonth: false },
  { name: "D", claimedAt: "2000-06-15 09:00:00+00", channel: "email", kind: "admin_message", released: true, in24h: false, inMonth: false },
  { name: "E", claimedAt: "2000-06-15 08:00:00+00", channel: "inapp", kind: "admin_message", released: false, in24h: false, inMonth: false },
  { name: "F", claimedAt: "2000-06-15 07:00:00+00", channel: "email", kind: "match_alert", released: false, in24h: false, inMonth: false },
  { name: "G (exactly 24 h before now: strict >)", claimedAt: "2000-06-14 12:00:00+00", channel: "email", kind: "admin_message", released: false, in24h: false, inMonth: true },
  { name: "H (exactly the UTC month start: >=)", claimedAt: "2000-06-01 00:00:00+00", channel: "email", kind: "admin_message", released: false, in24h: false, inMonth: true },
  { name: "I (one millisecond before the month start)", claimedAt: "2000-05-31 23:59:59.999+00", channel: "email", kind: "admin_message", released: false, in24h: false, inMonth: false },
];
const EXPECT_24H = ROWS.filter((r) => r.in24h).length;
const EXPECT_MONTH = ROWS.filter((r) => r.inMonth).length;
const ids = ROWS.map(() => ({ id: randomUUID(), subject: randomUUID() }));
const idList = ids.map((i) => `'${i.id}'::uuid`).join(", ");

function sql(label: string, script: string): string {
  const r = runN1Sql(script);
  if (!r.ok) throw new Error(`${label}: ${r.stderr.split("\n").find((l) => /ERROR/.test(l)) ?? "sql failed"}`);
  return r.stdout;
}

const reader = () => emailClaimLedgerFromClient(admin);

/** The claim function's own predicates, in plain SQL, at the fixed now: "24h|month". */
function sqlCounts(): { d24: number; month: number } {
  const out = sql(
    "sql counts",
    `select count(*) filter (where claimed_at > ${NOW_SQL} - interval '24 hours') || '|' || count(*) filter (where claimed_at >= (date_trunc('month', ${NOW_SQL} at time zone 'UTC') at time zone 'UTC'))
       from public.notification_deliveries where channel = 'email' and kind = 'admin_message' and released_at is null;`,
  ).trim();
  const [d24, month] = out.split("|").map(Number);
  return { d24, month };
}

function unseed(): void {
  sql("unseed", `set session_replication_role = replica; delete from public.notification_deliveries where id in (${idList});`);
}

function seed(): void {
  const values = ROWS.map((r, i) => `('${ids[i].id}'::uuid, (select id from ledger_user), '${r.kind}', '${ids[i].subject}'::uuid, '${r.channel}', '${r.claimedAt}'::timestamptz, ${r.released ? `'${r.claimedAt}'::timestamptz` : "null"})`).join(",\n  ");
  sql(
    "seed",
    `
begin;
create temporary table ledger_user on commit drop as
  select id from public.profiles where created_at < now() - interval '1 hour' order by id limit 1;
insert into auth.users (id, email, instance_id, aud, role)
  select gen_random_uuid(), '${EMAIL_TAG}1@example.test', '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated'
  where not exists (select 1 from ledger_user) and not exists (select 1 from auth.users where email like '${EMAIL_TAG}%');
insert into ledger_user select id from auth.users where email like '${EMAIL_TAG}%' and not exists (select 1 from ledger_user);
insert into public.notification_deliveries (id, user_id, kind, subject_id, channel, claimed_at, released_at)
values
  ${values};
commit;
`,
  );
}

beforeAll(() => {
  requireN1Db();
}, 300_000);

afterAll(() => {
  unseed();
  sql("teardown user", `delete from auth.users where email like '${EMAIL_TAG}%';`);
  const left = sql(
    "teardown check",
    `select (select count(*) from public.notification_deliveries where id in (${idList})) + (select count(*) from auth.users where email like '${EMAIL_TAG}%');`,
  ).trim();
  if (left !== "0") throw new Error(`teardown: ${left} rows of this file's own are still there`);
}, 300_000);

describe("the real mass-email claim reader", () => {
  it("1. live: right now it returns two whole numbers of 0 or more, without an error", async () => {
    const counts = await reader().emailClaimCounts(Date.now());
    for (const n of [counts.claims24h, counts.claimsMonth]) {
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
    }
  });

  it("2. seeded rows of the year 2000 move the reader by exactly the expected deltas, and the claim function's predicates in SQL agree", async () => {
    let last = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      unseed();
      const t0 = Date.now();
      const baseReader = await reader().emailClaimCounts(NOW_MS);
      const baseSql = sqlCounts();
      seed();
      const afterReader = await reader().emailClaimCounts(NOW_MS);
      const afterSql = sqlCounts();
      console.info(`[ledger-real-db] seeded ${ROWS.length} rows in ${Date.now() - t0} ms (attempt ${attempt})`);
      const got = {
        reader24h: afterReader.claims24h - baseReader.claims24h,
        readerMonth: afterReader.claimsMonth - baseReader.claimsMonth,
        sql24h: afterSql.d24 - baseSql.d24,
        sqlMonth: afterSql.month - baseSql.month,
      };
      last = `expected 24h +${EXPECT_24H} and month +${EXPECT_MONTH}; reader ${got.reader24h}/${got.readerMonth}, sql ${got.sql24h}/${got.sqlMonth}`;
      if (got.reader24h === EXPECT_24H && got.readerMonth === EXPECT_MONTH && got.sql24h === EXPECT_24H && got.sqlMonth === EXPECT_MONTH) {
        last = "";
        break;
      }
    }
    // A failure carries both numbers and the predicate. A second attempt covers a real claim from another test landing between the two reads.
    expect(last, `predicate: channel email, kind admin_message, released_at null, 24h claimed_at > now - 24h, month claimed_at >= UTC month start: ${last}`).toBe("");
  });

  it("3. the return value has exactly the two keys claims24h and claimsMonth: no person, no address", async () => {
    const counts = await reader().emailClaimCounts(NOW_MS);
    expect(Object.keys(counts).sort()).toEqual(["claims24h", "claimsMonth"]);
  });
});
