/**
 * 0292 round trip against the real catalogue: the privileges on public.applications (table ACL and column ACLs) are read, the rollback file runs, they are read again,
 * the migration runs again, and they are read once more. All in ONE transaction that always ends in a rollback, so the database is the same afterwards.
 *
 * CI only: it needs the local stack's Postgres container (tests/support/local-psql.ts). WITH CI=true anything that stops the run FAILS the test.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runSql, type SqlResult } from "../support/local-psql";
import { isLockConflict, retryOnLockConflict } from "../support/psql-lock-retry";

const read = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");
const MIGRATION = "supabase/migrations/0292_screening_results_database_only.sql";
const ROLLBACK = "supabase/rollbacks/0292_screening_results_database_only.rollback.sql";

const acl = (label: string) =>
  `select '${label}|table|' || relacl::text from pg_class where oid = 'public.applications'::regclass;\n` +
  `select '${label}|column|' || attname || '|' || attacl::text from pg_attribute where attrelid = 'public.applications'::regclass and attacl is not null order by attname;`;

function run(): string {
  const sql = ["set lock_timeout = '3s';", "begin;", acl("migrated"), read(ROLLBACK), acl("rolledback"), read(MIGRATION), acl("again"), "rollback;"].join("\n");
  let result!: SqlResult;
  retryOnLockConflict(() => {
    result = runSql(sql);
    if (!result.ok && isLockConflict(new Error(result.stderr))) throw new Error(result.stderr);
  });
  if (!result.ok) throw new Error(`the round-trip script failed:\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

const lines = (out: string, label: string) => out.split("\n").filter((l) => l.startsWith(`${label}|`)).map((l) => l.slice(label.length + 1));

describe.skipIf(process.env.CI !== "true")("0292: rollback and re-apply on the local stack (CI only)", () => {
  it("the rollback gives back table-level INSERT and UPDATE with no column grants, and re-applying restores the migrated privileges", () => {
    const out = run();
    const migrated = lines(out, "migrated");
    const rolledBack = lines(out, "rolledback");

    expect(migrated.filter((l) => l.startsWith("table|"))[0]).toContain("authenticated=rd/");
    expect(migrated.filter((l) => l.startsWith("column|")).length, "start from a database that has 0292 applied").toBeGreaterThan(10);
    expect(migrated.join("\n")).not.toContain("column|screening_passed|");

    /* What the table held before 0292: select, insert, update and delete for authenticated, select for anon, nothing on any column. */
    expect(rolledBack).toHaveLength(1);
    expect(rolledBack[0]).toContain("authenticated=arwd/");
    expect(rolledBack[0]).toContain("anon=r/");

    expect(lines(out, "again")).toEqual(migrated);
  }, 180_000);
});
