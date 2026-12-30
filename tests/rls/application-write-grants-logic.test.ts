/**
 * The comparison behind tests/rls/application-screening-result-grants.test.ts, on planted grants, with no database.
 */
import { describe, expect, it } from "vitest";
import { applicationWriteFindings, type GrantRow } from "../support/application-write-grants";

const COLUMNS = ["id", "stage", "screening_passed"];
const column = (name: string, privilege_type: string, grantee = "authenticated"): GrantRow => ({ source: "column", object_name: `applications.${name}`, grantee, privilege_type });
const RIGHT = ["id", "stage"].flatMap((c) => [column(c, "INSERT"), column(c, "UPDATE")]);
const CLEAN = { tableWide: [], tooMuch: [], missing: [] };

describe("applicationWriteFindings", () => {
  it("is clean when every column but the database-written one is granted by name", () => {
    expect(applicationWriteFindings(COLUMNS, [...RIGHT, { source: "table", object_name: "applications", grantee: "authenticated", privilege_type: "SELECT" }])).toEqual(CLEAN);
  });

  it("names a column added without its grant", () => {
    expect(applicationWriteFindings([...COLUMNS, "added_later"], RIGHT).missing).toEqual(["INSERT added_later", "UPDATE added_later"]);
  });

  it("names half a grant", () => {
    expect(applicationWriteFindings([...COLUMNS, "added_later"], [...RIGHT, column("added_later", "INSERT")]).missing).toEqual(["UPDATE added_later"]);
  });

  it("names a table-level write grant", () => {
    const table: GrantRow = { source: "table", object_name: "applications", grantee: "authenticated", privilege_type: "UPDATE" };
    expect(applicationWriteFindings(COLUMNS, [...RIGHT, table]).tableWide).toEqual(["authenticated UPDATE"]);
  });

  it("names a grant on a database-written column, and any write grant held by anon or PUBLIC", () => {
    const found = applicationWriteFindings(COLUMNS, [...RIGHT, column("screening_passed", "UPDATE"), column("stage", "INSERT", "anon"), column("id", "UPDATE", "public")]).tooMuch;
    expect(found).toEqual(["anon INSERT applications.stage", "authenticated UPDATE applications.screening_passed", "public UPDATE applications.id"]);
  });
});
