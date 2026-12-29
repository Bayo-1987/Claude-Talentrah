/**
 * JOBS-COMPANY-INDEX (0289): the job page reads the company's other open postings on every request (`siblingPostingsFor`),
 * and nothing indexed `company_name`, so each read walked the table.
 *
 * The index is PLAIN, not `where status = 'open'`, and these tests hold it that way. PostgREST sends `status` as a parameter,
 * so a generic plan cannot prove a partial index's predicate; and under row level security the enum comparison is not a leakproof
 * index condition. `company_name =` is, so it is the only column in the index condition.
 *
 * The database checks need the local stack (tests/support/local-psql). Every fixture is inserted and read inside one transaction
 * that is rolled back.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runSql } from "../support/local-psql";

const INDEX = "job_postings_company_name_idx";
const read = (file: string) => {
  const full = path.join(process.cwd(), file);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};
const statements = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);

describe("the 0289 files", () => {
  it("build the index with one CONCURRENTLY statement: no transaction, no predicate, and no IF NOT EXISTS", () => {
    // IF NOT EXISTS would skip the INVALID index a failed build leaves behind, and record the migration as applied.
    expect(statements(read("supabase/migrations/0289_job_postings_company_name_index.sql"))).toEqual([
      `create index concurrently ${INDEX} on public.job_postings (company_name)`,
    ]);
  });

  it("are undone by one concurrent drop", () => {
    expect(statements(read("supabase/rollbacks/0289_job_postings_company_name_index.rollback.sql"))).toEqual([
      `drop index concurrently if exists public.${INDEX}`,
    ]);
  });

  it("serve the query the job page still sends", () => {
    const source = read("src/app/(app)/jobs/[id]/job-for-request.ts").replace(/\s+/g, " ");
    expect(source).toContain('.from("job_postings") .select("title, company_name, location, work_type") .eq("company_name", companyName) .eq("status", "open") .or(OPEN_UNEXPIRED_FILTER) .neq("id", id) .limit(300);');
  });
});

describe("the index in the database", () => {
  it("exists, is valid and ready, covers company_name only, and has no predicate", () => {
    const res = runSql(`
      select i.indisvalid, i.indisready, i.indpred is null, pg_get_indexdef(i.indexrelid)
      from pg_index i where i.indexrelid = to_regclass('public.${INDEX}');`);
    expect(res.stderr).toBe("");
    expect(res.stdout.trim()).toBe(`t|t|t|CREATE INDEX ${INDEX} ON public.job_postings USING btree (company_name)`);
  });
});

const CLAIMS = { anon: '{"role":"anon"}', authenticated: `{"role":"authenticated","sub":"${randomUUID()}"}` };
type Role = keyof typeof CLAIMS;

/** The statement PostgREST sends for the sibling read: the same select, filters and limit, every value a parameter. */
const PREPARE = `prepare siblings(text, public.job_status, uuid, bigint) as
  select id, title, company_name, location, work_type from public.job_postings
  where company_name = $1 and status = $2 and id <> $3 limit $4;`;

interface PlanNode { "Node Type": string; "Index Name"?: string; "Index Cond"?: string; "Recheck Cond"?: string; Plans?: PlanNode[] }
const flatten = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(flatten)];

describe.each(["anon", "authenticated"] as Role[])("the sibling read as %s", (role) => {
  it.each(["force_custom_plan", "force_generic_plan"])("can be answered from the index with %s", (mode) => {
    // enable_seqscan is off so the answer does not depend on how many rows this database happens to hold: the question is whether
    // the planner CAN use the index for this statement, under this role's policy. A partial index fails here on the generic plan.
    const res = runSql(`
      begin;
      set local role ${role};
      set local request.jwt.claims = '${CLAIMS[role]}';
      set local enable_seqscan = off;
      set local plan_cache_mode = ${mode};
      ${PREPARE}
      explain (format json, costs off) execute siblings('Acme', 'open', '${randomUUID()}', 300);
      rollback;`);
    expect(res.stderr).toBe("");
    const json = res.stdout.slice(res.stdout.indexOf("["), res.stdout.lastIndexOf("]") + 1);
    const nodes = flatten((JSON.parse(json) as { Plan: PlanNode }[])[0].Plan);
    const onIndex = nodes.find((n) => n["Index Name"] === INDEX);
    expect(onIndex, `the plan was: ${nodes.map((n) => `${n["Node Type"]} ${n["Index Name"] ?? ""}`).join(" > ")}`).toBeDefined();
    expect(onIndex!["Index Cond"]).toContain("company_name = ");
  });
});

describe("the sibling list is the same with and without the index", () => {
  const company = `Jci ${randomUUID()}`;
  const verifiedOrg = randomUUID();
  const unverifiedOrg = randomUUID();
  const owner = randomUUID();
  const keeper = randomUUID();

  const posting = (tag: string, extra: { org?: string; status?: string; unlisted?: boolean; superseded?: boolean } = {}) => `
    insert into public.job_postings (id, source_type, organization_id, title, company_name, description, dedup_fingerprint, status, unlisted_at, superseded_at, superseded_by)
    values (${tag === "keeper" ? `'${keeper}'` : "gen_random_uuid()"}, '${extra.org ? "internal" : "external"}', ${extra.org ? `'${extra.org}'` : "null"},
      '${tag}', '${company}', 'fixture', 'jci-${tag}-${keeper}', '${extra.status ?? "open"}',
      ${extra.unlisted ? "now()" : "null"}, ${extra.superseded ? "now()" : "null"}, ${extra.superseded ? `'${keeper}'` : "null"});`;

  const listAs = (role: Role, useIndex: boolean): string[] => {
    const res = runSql(`
      begin;
      insert into auth.users (id, aud, role, email) values ('${owner}', 'authenticated', 'authenticated', 'jci-' || '${owner}' || chr(64) || 'example.test');
      insert into public.organizations (id, name, verified, created_by) values ('${verifiedOrg}', 'Jci verified ${verifiedOrg}', true, '${owner}'), ('${unverifiedOrg}', 'Jci unverified ${unverifiedOrg}', false, '${owner}');
      ${posting("keeper")}
      ${posting("open")}
      ${posting("verified-org", { org: verifiedOrg })}
      ${posting("unverified-org", { org: unverifiedOrg })}
      ${posting("superseded", { superseded: true })}
      ${posting("unlisted", { unlisted: true })}
      ${posting("closed", { status: "closed" })}
      ${posting("removed", { status: "removed" })}
      ${posting("draft", { status: "draft" })}
      set local role ${role};
      set local request.jwt.claims = '${CLAIMS[role]}';
      set local enable_seqscan = ${useIndex ? "off" : "on"};
      set local enable_indexscan = ${useIndex ? "on" : "off"};
      set local enable_bitmapscan = ${useIndex ? "on" : "off"};
      ${PREPARE}
      execute siblings('${company}', 'open', '${keeper}', 300);
      rollback;`);
    expect(res.stderr).toBe("");
    // one line per row, "id|title|company|location|work_type"
    return res.stdout.split("\n").map((line) => line.split("|")).filter((cells) => cells[2] === company).map((cells) => cells[1]).sort();
  };

  it.each(["anon", "authenticated"] as Role[])("as %s: the same rows either way, without the hidden ones", (role) => {
    const without = listAs(role, false);
    const withIndex = listAs(role, true);
    expect(withIndex).toEqual(without);
    expect(without).toEqual(expect.arrayContaining(["open", "verified-org"]));
    for (const hidden of ["keeper", "unverified-org", "superseded", "closed", "removed", "draft"]) expect(without).not.toContain(hidden);
    // "unlisted" is deliberately not asserted either way: the read policy returns unlisted rows today and the sibling query has no
    // filter for them. This change does not touch that; only that the index changes nothing.
  });
});
