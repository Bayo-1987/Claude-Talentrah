/**
 * 0293 round trip against the real catalogue: the trigger and its two functions (definitions and privileges) are read, the rollback file runs, they are read again,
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
const MIGRATION = "supabase/migrations/0293_applied_needs_the_job_form.sql";
const ROLLBACK = "supabase/rollbacks/0293_applied_needs_the_job_form.rollback.sql";

const catalog = (label: string) =>
  `select '${label}|function|' || p.proname || '|' || p.prosecdef || '|' || coalesce(p.proacl::text, '') || '|' || md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('application_form_missing', 'require_application_form') order by p.proname;\n` +
  `select '${label}|trigger|' || pg_get_triggerdef(t.oid) from pg_trigger t where t.tgrelid = 'public.applications'::regclass and t.tgname = 'applications_require_form';`;

function run(): string {
  const sql = ["set lock_timeout = '3s';", "begin;", catalog("migrated"), read(ROLLBACK), catalog("rolledback"), read(MIGRATION), catalog("again"), "rollback;"].join("\n");
  let result!: SqlResult;
  retryOnLockConflict(() => {
    result = runSql(sql);
    if (!result.ok && isLockConflict(new Error(result.stderr))) throw new Error(result.stderr);
  });
  if (!result.ok) throw new Error(`the round-trip script failed:\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

const lines = (out: string, label: string) => out.split("\n").filter((l) => l.startsWith(`${label}|`)).map((l) => l.slice(label.length + 1));

describe.skipIf(process.env.CI !== "true")("0293: rollback and re-apply on the local stack (CI only)", () => {
  it("the rollback removes the trigger and both functions, and re-applying restores them with the same definitions and privileges", () => {
    const out = run();
    const migrated = lines(out, "migrated");

    expect(migrated, "start from a database that has 0293 applied").toHaveLength(3);
    for (const fn of migrated.filter((l) => l.startsWith("function|"))) {
      expect(fn).not.toMatch(/authenticated=|anon=/);
      expect(fn.split("|")[2]).toBe("true");
    }
    expect(migrated.join("\n")).toContain("AFTER INSERT OR UPDATE OF applied_at, stage, job_posting_id, user_id ON public.applications");
    expect(lines(out, "rolledback")).toEqual([]);
    expect(lines(out, "again")).toEqual(migrated);
  }, 180_000);
});
