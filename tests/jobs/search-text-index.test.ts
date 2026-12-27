/**
 * SEARCH-SPEED-1 (0290): a signed-in job search timed out (57014). Under row level security `@@` is not leakproof, so the
 * GIN index on search_vector was never used and every open posting was read.
 *
 * The fix is `job_search_private.matching_open_posting_ids` (SECURITY DEFINER, ids only, in a schema the API does not expose)
 * read by `search_job_postings`, which stays SECURITY INVOKER. These tests hold both halves: who can reach the inner function,
 * and that every caller still sees exactly the rows row level security allows.
 *
 * The database checks need the local stack (tests/support/local-psql).
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { admin, createAuthedTestUser, deleteTestUsers, type DB } from "../support/auth";
import { deleteOrgsCascade } from "../support/delete-orgs";
import { runSql } from "../support/local-psql";

const MIGRATION = "supabase/migrations/0290_job_search_uses_text_index.sql";
const ROLLBACK = "supabase/rollbacks/0290_job_search_uses_text_index.rollback.sql";
const INNER = "job_search_private.matching_open_posting_ids(text, timestamptz, public.job_source_type)";
const OUTER = "public.search_job_postings(text, timestamptz, public.job_source_type, public.work_type[], public.seniority_level[], uuid[])";

const read = (file: string) => {
  const full = path.join(process.cwd(), file);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};
/** The text of `create or replace function public.search_job_postings(…) … $$ body $$;` in a file, or "". */
const searchFunctionIn = (sql: string) => {
  const start = sql.indexOf("create or replace function public.search_job_postings(");
  if (start === -1) return "";
  const body = sql.indexOf("as $$", start);
  return sql.slice(start, sql.indexOf("$$;", body + 5) + 3);
};
const bodyOf = (definition: string) => definition.slice(definition.indexOf("as $$") + 5, definition.lastIndexOf("$$"));
/** A word nobody else's fixtures can contain: letters only, so the parser keeps it as one word. */
const word = () => `qz${randomUUID().replace(/-/g, "").slice(0, 14).replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)])}`;
const SINCE = new Date(Date.now() - 30 * 86_400_000).toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe("the 0290 files", () => {
  it("never expose the private schema through the API", () => {
    const schemas = read("supabase/config.toml").match(/^schemas\s*=\s*\[(.*)\]/m)?.[1] ?? "";
    expect(schemas).toContain("public");
    expect(schemas).not.toContain("job_search_private");
    expect(read(MIGRATION)).toMatch(/NEVER add this schema to the API/);
  });

  it("roll back to 0127's function exactly, then remove the inner function and its schema", () => {
    const rollback = read(ROLLBACK);
    const before = searchFunctionIn(read("supabase/migrations/0127_search_admits_path3_approved.sql"));
    expect(before).not.toBe("");
    expect(searchFunctionIn(rollback)).toBe(before);
    expect(rollback).toMatch(/drop function if exists job_search_private\.matching_open_posting_ids\(text, timestamptz, public\.job_source_type\);\s*drop schema if exists job_search_private;/);
    expect(rollback).not.toMatch(/cascade/i);
  });

  it("actually roll back on the database, inside a transaction that is thrown away", () => {
    const res = runSql(`
      begin;
      ${read(ROLLBACK)}
      select 'schema=' || (to_regnamespace('job_search_private') is null)::text;
      select 'body=' || md5(prosrc) from pg_proc where oid = '${OUTER}'::regprocedure;
      select 'grants=' || has_function_privilege('authenticated', '${OUTER}', 'execute')::text || has_function_privilege('anon', '${OUTER}', 'execute')::text;
      rollback;`);
    expect(res.stderr).toBe("");
    const before = bodyOf(searchFunctionIn(read("supabase/migrations/0127_search_admits_path3_approved.sql")));
    const md5 = runSql(`select md5($body$${before}$body$);`).stdout.trim();
    expect(res.stdout).toContain("schema=true");
    expect(res.stdout).toContain(`body=${md5}`);
    expect(res.stdout).toContain("grants=truefalse");
  });
});

describe("who can reach the inner function", () => {
  it("is a definer function with an empty search_path, returning ids only", () => {
    const res = runSql(`
      select prosecdef, provolatile, proretset, prorettype::regtype, proconfig
      from pg_proc where oid = to_regprocedure('${INNER}');`);
    expect(res.stderr).toBe("");
    expect(res.stdout.trim()).toBe(`t|s|t|uuid|{"search_path=\\"\\""}`);
  });

  it("can be executed by authenticated and service_role only, and the schema used by no one else", () => {
    const res = runSql(`
      select r, has_function_privilege(r, '${INNER}', 'execute'), has_schema_privilege(r, 'job_search_private', 'usage')
      from unnest(array['anon','authenticated','service_role']) r;
      select 'public=' || count(*) from pg_proc p, aclexplode(p.proacl) a where p.oid = to_regprocedure('${INNER}') and a.grantee = 0;`);
    expect(res.stderr).toBe("");
    expect(res.stdout.trim().split("\n")).toEqual(["anon|f|f", "authenticated|t|t", "service_role|t|t", "public=0"]);
  });

  it("search_job_postings itself stays a security invoker function that anon cannot execute", () => {
    const res = runSql(`
      select prosecdef, has_function_privilege('anon', oid, 'execute'), has_function_privilege('authenticated', oid, 'execute')
      from pg_proc where oid = '${OUTER}'::regprocedure;`);
    expect(res.stdout.trim()).toBe("f|f|t");
  });
});

describe("the index under the signed-in role", () => {
  it("is scanned by a signed-in search", () => {
    // EXPLAIN on a function call shows only "Function Scan" (and auto_explain is not available to this role), so the proof is
    // the index's own scan counter, read before and after a signed-in call inside one transaction.
    // The planner needs rows and statistics to prefer the index: on a near-empty table it reads the status index instead. So
    // 3,000 open postings are added and analysed here, and everything is rolled back. Under the old function the counter
    // stayed where it was however many rows there were.
    const w = word();
    const res = runSql(`
      begin;
      insert into public.job_postings (source_type, title, company_name, description, structured_jd, status, posted_at, dedup_fingerprint)
      select 'external', 'Role ' || g, 'Scan ${w}', 'Body text ' || g, '{}'::jsonb, 'open', now(), '${w}-scan-' || g
      from generate_series(1, 3000) g;
      analyze public.job_postings;
      select 'before=' || pg_stat_get_xact_numscans('public.job_postings_search_vector_idx'::regclass);
      set local role authenticated;
      set local request.jwt.claims = '{"role":"authenticated","sub":"${randomUUID()}"}';
      set local enable_seqscan = off;
      select count(*) from public.search_job_postings('${word()}', now() - interval '30 days');
      reset role;
      select 'after=' || pg_stat_get_xact_numscans('public.job_postings_search_vector_idx'::regclass);
      rollback;`);
    expect(res.stderr).toBe("");
    const count = (label: string) => Number(res.stdout.match(new RegExp(`${label}=(\\d+)`))?.[1]);
    expect(count("after")).toBeGreaterThan(count("before"));
  }, 60_000);
});

describe("the 1,000 cap", () => {
  it("is applied after row level security, so hidden rows take none of its places", () => {
    const w = word();
    // 1,005 visible postings and 5 superseded ones that would outrank them (the word is in the title). Rolled back.
    const insert = (title: string, description: string, superseded: string, n: number, tag: string) => `
      insert into public.job_postings (source_type, title, company_name, description, structured_jd, status, posted_at, dedup_fingerprint, superseded_at)
      select 'external', ${title}, 'Cap ${w}', ${description}, '{}'::jsonb, 'open', now(), '${w}-${tag}-' || g, ${superseded}
      from generate_series(1, ${n}) g;`;
    const res = runSql(`
      begin;
      ${insert("'Role ' || g", `'Body text ${w}'`, "null", 1005, "seen")}
      ${insert(`'${w} ' || g`, "'Body text'", "now()", 5, "hidden")}
      set local role authenticated;
      set local request.jwt.claims = '{"role":"authenticated","sub":"${randomUUID()}"}';
      select count(*) || '|' || count(*) filter (where title like '${w}%') from public.search_job_postings('${w}', now() - interval '30 days');
      rollback;`);
    expect(res.stderr).toBe("");
    expect(res.stdout).toContain("1000|0");
  }, 60_000);
});

describe("each caller sees the rows row level security allows, in rank order", () => {
  const WORD = word();
  const run = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  const userIds: string[] = [];
  const orgIds: string[] = [];
  let seeker: DB;
  let member: DB;
  let adminUser: DB;
  let anon: DB;

  type Fixture = Record<string, unknown> & { key: string };
  const insert = async (rows: Fixture[]) => {
    // One at a time: a bulk insert fills a key one row omits with NULL instead of the column default.
    for (const { key, ...extra } of rows) {
      const { data, error } = await admin
        .from("job_postings")
        .insert({
          source_type: "external",
          title: `Role ${key}`,
          company_name: `STI-${run} Co`,
          description: `The ${WORD} role, fixture ${key}.`,
          structured_jd: {},
          dedup_fingerprint: `sti-${run}-${key}`,
          status: "open",
          posted_at: daysAgo(2),
          work_type: "remote",
          seniority: "mid",
          ...extra,
        } as never)
        .select("id")
        .single();
      if (error) throw new Error(`fixture ${key}: ${error.message}`);
      ids[key] = (data as { id: string }).id;
    }
  };

  const keys = async (client: DB, filters: Record<string, unknown> = {}) => {
    const { data, error } = await client.rpc("search_job_postings", { p_query: WORD, p_since: SINCE, ...filters } as never);
    if (error) throw new Error(`search: ${error.code} ${error.message}`);
    const byId = new Map(Object.entries(ids).map(([k, v]) => [v, k]));
    return (data as { id: string }[]).map((r) => byId.get(r.id) ?? r.id);
  };

  // Ties for the last-key test: the bigger id goes in first, so insertion order is the wrong order.
  const [small, big] = [randomUUID(), randomUUID()].sort();

  beforeAll(async () => {
    const [s, m, a] = await Promise.all(["sti-seeker", "sti-member", "sti-admin"].map((p) => createAuthedTestUser(p)));
    userIds.push(s.id, m.id, a.id);
    [seeker, member, adminUser] = [s.client, m.client, a.client];
    anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } }) as unknown as DB;
    const adminRow = await admin.from("admin_users").insert({ id: a.id, email: a.email } as never);
    if (adminRow.error) throw new Error(`admin row: ${adminRow.error.message}`);

    const org = async (name: string, verified: boolean, owner: string) => {
      const { data, error } = await admin.from("organizations").insert({ name: `STI-TEST ${name} ${run}`, created_by: owner, verified }).select("id").single();
      if (error) throw new Error(`fixture org: ${error.message}`);
      orgIds.push(data.id);
      return data.id;
    };
    const verified = await org("Verified", true, a.id);
    const unverified = await org("Unverified", false, m.id);
    const membership = await admin.from("organization_members").insert({ organization_id: unverified, user_id: m.id } as never);
    if (membership.error) throw new Error(`membership: ${membership.error.message}`);

    const own = (extra: Record<string, unknown>) => ({ source_type: "internal", organization_id: unverified, ...extra });
    await insert([
      { key: "title-hit", title: `${WORD} lead`, posted_at: daysAgo(5) },
      { key: "plain", posted_at: daysAgo(1), work_type: "hybrid", seniority: "senior" },
      { key: "closed", status: "closed" },
      { key: "removed", status: "removed", removed_at: daysAgo(1) },
      { key: "draft", status: "draft" },
      { key: "superseded", superseded_at: daysAgo(1), posted_at: daysAgo(3) },
      { key: "unlisted", unlisted_at: daysAgo(1) },
      { key: "old", posted_at: daysAgo(45) },
      { key: "verified", source_type: "internal", organization_id: verified, posted_at: daysAgo(4) },
      { key: "own-open", ...own({ posted_at: daysAgo(6) }) },
      { key: "own-unlisted", ...own({ unlisted_at: daysAgo(1), posted_at: daysAgo(7) }) },
      { key: "own-superseded", ...own({ superseded_at: daysAgo(1), posted_at: daysAgo(8) }) },
      { key: "own-approved", ...own({ unlisted_at: daysAgo(1), admin_review_decision: "approved", posted_at: daysAgo(9) }) },
      { key: "own-closed", ...own({ status: "closed" }) },
      { key: "own-draft", ...own({ status: "draft" }) },
      { key: "own-removed", ...own({ status: "removed", removed_at: daysAgo(1) }) },
    ]);
  }, 120_000);

  afterAll(async () => {
    const { error } = await admin.from("job_postings").delete().eq("company_name", `STI-${run} Co`);
    if (error) process.stdout.write(`search-text-index cleanup failed: ${error.message}\n`);
    await deleteOrgsCascade(admin, orgIds);
    await deleteTestUsers(userIds);
  });

  const SEEKER = ["title-hit", "plain", "verified", "own-approved"];
  const MEMBER = ["title-hit", "plain", "verified", "own-open", "own-unlisted", "own-superseded", "own-approved"];

  it("a signed-in seeker: title hit first, then newest; nothing closed, removed, draft, unlisted, superseded, unverified or old", async () => {
    expect(await keys(seeker)).toEqual(SEEKER);
  });

  it("an organisation member also sees their own unverified, unlisted and superseded open rows", async () => {
    expect(await keys(member)).toEqual(MEMBER);
  });

  it("a signed-in user who is also an admin sees what any seeker sees", async () => {
    expect(await keys(adminUser)).toEqual(SEEKER);
  });

  it("the service role sees every open match except an unlisted one that is not approved", async () => {
    expect(await keys(admin)).toEqual(["title-hit", "plain", "superseded", "verified", "own-open", "own-superseded", "own-approved"]);
  });

  it("anon is refused", async () => {
    const { error } = await anon.rpc("search_job_postings", { p_query: WORD, p_since: SINCE } as never);
    expect(error?.code).toBe("42501");
  });

  it("keeps the source, work type, seniority and id filters", async () => {
    expect(await keys(seeker, { p_source_type: "external" })).toEqual(["title-hit", "plain"]);
    expect(await keys(seeker, { p_source_type: "internal" })).toEqual(["verified", "own-approved"]);
    expect(await keys(seeker, { p_work_types: ["hybrid"] })).toEqual(["plain"]);
    expect(await keys(seeker, { p_seniorities: ["senior"] })).toEqual(["plain"]);
    expect(await keys(seeker, { p_ids: [ids["verified"], ids["own-open"], ids["closed"]] })).toEqual(["verified"]);
    expect(await keys(seeker, { p_ids: [] })).toEqual([]);
  });

  it("the inner function, called directly in SQL, returns only open matches inside the window", () => {
    // It sees past row level security on purpose (superseded, unlisted and unverified ids are here); the schema being
    // closed to the API is what keeps those ids from a client.
    const res = runSql(`select * from job_search_private.matching_open_posting_ids('${WORD}', '${SINCE}', null);`);
    expect(res.stderr).toBe("");
    const expected = ["title-hit", "plain", "superseded", "unlisted", "verified", "own-open", "own-unlisted", "own-superseded", "own-approved"];
    expect(res.stdout.trim().split("\n").sort()).toEqual(expected.map((k) => ids[k]).sort());
  });

  it("no client can call the inner function through the API, by any route", async () => {
    const args = { p_query: WORD, p_since: SINCE, p_source_type: null };
    for (const client of [anon, seeker, admin]) {
      const loose = client as unknown as {
        rpc: (fn: string, a: unknown) => Promise<{ data: unknown; error: { code: string } | null }>;
        schema: (s: string) => { rpc: (fn: string, a: unknown) => Promise<{ data: unknown; error: { code: string } | null }> };
      };
      const plain = await loose.rpc("matching_open_posting_ids", args);
      expect(plain.data).toBeNull();
      expect(plain.error?.code).toBe("PGRST202");
      const schema = await loose.schema("job_search_private").rpc("matching_open_posting_ids", args);
      expect(schema.data).toBeNull();
      expect(schema.error?.code).toBe("PGRST106");
    }
  });

  it("breaks an exact tie by id, so two loads give the same order", async () => {
    const at = daysAgo(1);
    const tied = { title: `Tie ${run}`, description: `${WORD}tie role.`, posted_at: at };
    for (const id of [big, small]) {
      const { error } = await admin.from("job_postings").insert({
        id, source_type: "external", company_name: `STI-${run} Co`, structured_jd: {}, status: "open", dedup_fingerprint: `sti-${run}-tie-${id}`, ...tied,
      } as never);
      if (error) throw new Error(`tie fixture: ${error.message}`);
    }
    const { data, error } = await seeker.rpc("search_job_postings", { p_query: `${WORD}tie`, p_since: SINCE } as never);
    expect(error).toBeNull();
    expect((data as { id: string }[]).map((r) => r.id)).toEqual([small, big]);
  });
});
