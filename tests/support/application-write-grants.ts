/**
 * Which columns of public.applications the API roles can write, against the rule of migration 0292: screening results are
 * written only by the database. Pure, so it can be tried on planted grants without one.
 */
export interface GrantRow {
  source: string;
  object_name: string;
  grantee: string;
  privilege_type: string;
}

/** Columns a signed-in user holds neither INSERT nor UPDATE on. Adding to this list is a decision, not a fix for a failing test. */
export const DATABASE_WRITTEN_COLUMNS = ["screening_passed"] as const;

const WRITES = ["INSERT", "UPDATE"] as const;

export function applicationWriteFindings(columns: readonly string[], rows: readonly GrantRow[]) {
  const writes = rows.filter((r) => (WRITES as readonly string[]).includes(r.privilege_type));
  /* A table-level grant covers every column, and every column added later. */
  const tableWide = writes.filter((r) => r.source === "table" && r.object_name === "applications").map((r) => `${r.grantee} ${r.privilege_type}`);
  const onColumns = writes.filter((r) => r.source === "column" && r.object_name.startsWith("applications."));
  const held = new Set(onColumns.filter((r) => r.grantee === "authenticated").map((r) => `${r.object_name.slice("applications.".length)} ${r.privilege_type}`));
  const databaseWritten = DATABASE_WRITTEN_COLUMNS as readonly string[];
  return {
    tableWide: tableWide.sort(),
    /* Anything a client role holds on a database-written column, or anything at all for a role that is not a signed-in user. */
    tooMuch: onColumns
      .filter((r) => r.grantee !== "authenticated" || databaseWritten.includes(r.object_name.slice("applications.".length)))
      .map((r) => `${r.grantee} ${r.privilege_type} ${r.object_name}`)
      .sort(),
    /* A column a signed-in user should be able to write and cannot: the migration that added it did not grant it. */
    missing: columns
      .filter((c) => !databaseWritten.includes(c))
      .flatMap((c) => WRITES.filter((w) => !held.has(`${c} ${w}`)).map((w) => `${w} ${c}`))
      .sort(),
  };
}
