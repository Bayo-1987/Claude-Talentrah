/**
 * EXPIRED-AT-READ, the database part (0291): a job past its closing date is treated as closed by the database functions too, without waiting for the sweep.
 *
 * ONE RULE, `public.job_posting_is_open(status, expires_at)`: open AND (no date OR the date is after now). Equal to now is closed; a null date never passes. It must give the same answers as the app's
 * `isOpen` (src/lib/jobs/posting-open.ts). Used by: the Auto-Apply claim, job search (both 0290 functions), landing counts, promoted jobs, interview offers, duplicate handling and claim candidates.
 *
 * Needs the local stack. Fixtures for one function live inside one transaction that is rolled back, so no other test file sees them.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isOpen } from "@/lib/jobs/posting-open";
import { admin, createAuthedTestUser, deleteTestUsers, type DB } from "../support/auth";
import { haveLocalDb, runSql } from "../support/local-psql";

const MIGRATION = "supabase/migrations/0291_expired_postings_not_open.sql";
const ROLLBACK = "supabase/rollbacks/0291_expired_postings_not_open.rollback.sql";
const HELPER = "public.job_posting_is_open(public.job_status, timestamptz)";
const read = (file: string) => {
  const full = path.join(process.cwd(), file);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};

/** md5 of pg_get_functiondef for each function, taken from a fresh local database built from main BEFORE 0291. The rollback must give these back exactly. */
const BEFORE: Record<string, string> = JSON.parse(read("tests/jobs/fixtures/expired-at-read-before.json") || "{}");
const FUNCTIONS = Object.keys(BEFORE);

/** Runs a script that is expected to succeed, and returns its `key=value` lines. */
function facts(script: string): Record<string, string> {
  const res = runSql(script);
  expect(res.stderr).toBe("");
  return Object.fromEntries(res.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}
const letters = () => `qz${randomUUID().replace(/-/g, "").slice(0, 14).replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)])}`;

/** The four states a fixture posting comes in. `boundary` is exactly the transaction's now(). */
const DATES = { past: "now() - interval '1 minute'", boundary: "now()", nodate: "null", future: "now() + interval '3 days'" } as const;
type When = keyof typeof DATES;
const ALL: When[] = ["past", "boundary", "nodate", "future"];

let owner: { id: string; client: DB };
const anon = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

beforeAll(async () => {
  if (haveLocalDb()) owner = await createAuthedTestUser("expired-read");
});
afterAll(async () => {
  if (owner) await deleteTestUsers([owner.id]);
});

/** SQL: a verified organisation the test user owns, as temp table `o`. */
const orgSql = (name: string) => `
  create temp table o on commit drop as
    with made as (insert into public.organizations (name, created_by, verified) values ('${name}', '${owner.id}', true) returning id)
    select id from made;
  insert into public.organization_members (organization_id, user_id, role) select id, '${owner.id}', 'owner' from o;`;

/** SQL: one internal posting of organisation `o`, its id kept in temp table `p` under `key`. */
const internalSql = (key: string, when: When, extra: { status?: string; title?: string } = {}) => `
  with made as (
    insert into public.job_postings (source_type, organization_id, company_name, title, description, dedup_fingerprint, status, expires_at)
    select 'internal', o.id, 'QA Expired Co', '${extra.title ?? "QA role"}', repeat('A real role with enough words. ', 6), 'qa-${randomUUID()}', '${extra.status ?? "open"}', ${DATES[when]} from o
    returning id)
  insert into p select '${key}', id from made;`;
const P = `create temp table p (k text primary key, id uuid not null) on commit drop;`;

describe.runIf(haveLocalDb())("0291: the rule", () => {
  const STATUSES = ["open", "closed", "removed", "draft"] as const;
  const OFFSETS: Array<[string, number | null]> = [["a day past", -86_400], ["a second past", -1], ["exactly now", 0], ["a second ahead", 1], ["a day ahead", 86_400], ["no date", null]];

  it("gives the same answer as the app's isOpen for every status and date, the exact instant included", () => {
    const rows = STATUSES.flatMap((s) => OFFSETS.map(([, off]) => [s, off] as const));
    const out = facts(`
      select '${"r"}' || n || '=' || public.job_posting_is_open(s::public.job_status, case when off is null then null else now() + make_interval(secs => off) end)
      from (values ${rows.map(([s, off], n) => `(${n}, '${s}', ${off === null ? "null::int" : off})`).join(", ")}) as v(n, s, off);`);
    const now = Date.parse("2026-12-28T12:00:00.000Z");
    rows.forEach(([status, off], n) => {
      const expires_at = off === null ? null : new Date(now + off * 1000).toISOString();
      expect(out[`r${n}`], `${status}, ${off === null ? "no date" : `${off}s`}`).toBe(String(isOpen({ status, expires_at }, now)));
    });
    expect(Object.values(out).filter((v) => v === "true")).toHaveLength(3); // open with: a second ahead, a day ahead, no date
  });

  it("is a plain STABLE sql function with no SET clause, so it can be inlined, and every role that runs a caller may execute it", () => {
    const out = facts(`
      select 'shape=' || l.lanname || ',' || p.provolatile::text || ',' || p.prosecdef || ',' || p.proisstrict || ',' || coalesce(array_to_string(p.proconfig, ';'), 'none')
      from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('${HELPER}');
      select 'roles=' || string_agg(r || ':' || has_function_privilege(r, '${HELPER}', 'execute'), ' ' order by r) from unnest(array['anon','authenticated','service_role']) r;
      select 'public=' || count(*) from pg_proc p, aclexplode(p.proacl) a where p.oid = to_regprocedure('${HELPER}') and a.grantee = 0;`);
    expect(out).toEqual({ shape: "sql,s,false,false,none", roles: "anon:true authenticated:true service_role:true", public: "0" });
  });

  it("is inlined: a query using it plans the status and date tests themselves", () => {
    const res = runSql(`explain (costs off) select id from public.job_postings j where public.job_posting_is_open(j.status, j.expires_at);`);
    expect(res.stderr).toBe("");
    expect(res.stdout).not.toContain("job_posting_is_open");
    expect(res.stdout).toMatch(/expires_at IS NULL\) OR \(.*expires_at > now\(\)/);
  });
});

describe.runIf(haveLocalDb())("0291: the Auto-Apply claim", () => {
  const claim = (when: When | "closed") => {
    const [date, status] = when === "closed" ? (["nodate", "closed"] as const) : ([when, "open"] as const);
    return facts(`begin;
      ${P} ${orgSql(`QA claim ${randomUUID()}`)} ${internalSql("job", date, { status })}
      insert into public.match_scores (user_id, job_posting_id, score, tier, explanation)
        select '${owner.id}', id, 95, 'excellent', '{"matchedSkills":["a","b","c"],"missingSkills":[]}'::jsonb from p;
      insert into public.auto_apply_queue (user_id, job_posting_id, match_score, tier, source_type) select '${owner.id}', id, 95, 'excellent', 'internal' from p;
      update public.profiles set credits_balance = 500 where id = '${owner.id}';
      create temp table ledger_before on commit drop as select count(*) n from public.credit_ledger where user_id = '${owner.id}';
      select 'result=' || c.ok || ',' || c.reason || ',' || c.charge from p, lateral public.auto_apply_claim_submission(
        '${owner.id}', (select id from public.auto_apply_queue where user_id = '${owner.id}' and job_posting_id = p.id), 80, 10, 0, 60, false) c;
      select 'queue=' || q.status || ',' || q.credits_spent from public.auto_apply_queue q, p where q.job_posting_id = p.id;
      select 'balance=' || credits_balance from public.profiles where id = '${owner.id}';
      select 'ledger=' || ((select count(*) from public.credit_ledger where user_id = '${owner.id}') - n) from ledger_before;
      select 'applications=' || count(*) from public.applications a, p where a.job_posting_id = p.id;
      rollback;`);
  };

  it.each(["past", "boundary"] as const)("refuses a job that is open but %s, charges nothing and submits nothing, exactly as for a closed one", (when) => {
    const refused = { result: "false,job_closed,0", queue: "expired,0", balance: "500", ledger: "0", applications: "0" };
    expect(claim(when)).toEqual(refused);
    expect(claim("closed")).toEqual(refused);
  });

  it.each(["nodate", "future"] as const)("still submits a job with %s", (when) => {
    expect(claim(when)).toMatchObject({ result: "true,submitted,60", queue: "submitted,60" });
  });
});

describe.runIf(haveLocalDb())("0291: search, counts and promoted jobs", () => {
  it("search returns the postings with no date or a date ahead, not the expired ones (both functions)", () => {
    const word = letters();
    const out = facts(`begin;
      ${P} ${orgSql(`QA search ${randomUUID()}`)} ${ALL.map((w) => internalSql(w, w, { title: `${word} analyst` })).join("")}
      select 'inner=' || coalesce(string_agg(p.k, ',' order by p.k), '') from job_search_private.matching_open_posting_ids('${word}', now() - interval '30 days', null) m(id) join p using (id);
      select set_config('request.jwt.claims', '{"sub":"${owner.id}","role":"authenticated"}', true);
      grant select on p to authenticated;
      set local role authenticated;
      select 'outer=' || coalesce(string_agg(p.k, ',' order by p.k), '') from public.search_job_postings('${word}', now() - interval '30 days') s join p on p.id = s.id;
      rollback;`);
    expect(out.inner).toBe("future,nodate");
    expect(out.outer).toBe("future,nodate");
  });

  it("the landing counts leave expired postings out", () => {
    const counts = `select lagos_count || ',' || remote_count from public.job_landing_facet_counts(now() - interval '30 days')`;
    // One snapshot for the whole transaction, so the difference is exactly the rows added here.
    const out = facts(`begin isolation level repeatable read;
      select 'before=' || (${counts});
      ${P} ${orgSql(`QA counts ${randomUUID()}`)} ${ALL.map((w) => internalSql(w, w)).join("")}
      update public.job_postings set location = 'Lagos, Nigeria', work_type = 'remote' where id in (select id from p);
      select 'after=' || (${counts});
      rollback;`);
    const [lagos, remote] = out.before.split(",").map(Number);
    expect(out.after).toBe(`${lagos + 2},${remote + 2}`);
  });

  it("a paid slot is not shown for an expired job", () => {
    const out = facts(`begin;
      ${P} ${orgSql(`QA ads ${randomUUID()}`)} ${ALL.map((w) => internalSql(w, w)).join("")}
      insert into public.ad_campaigns (organization_id, job_posting_id, name, daily_rate_ngn, total_budget_ngn, created_by, status)
        select o.id, p.id, 'QA ' || p.k, 100, 1000, '${owner.id}', 'active' from o, p;
      insert into public.match_scores (user_id, job_posting_id, score, tier) select '${owner.id}', id, 95, 'excellent' from p;
      grant select on p to authenticated;
      select set_config('request.jwt.claims', '{"sub":"${owner.id}","role":"authenticated"}', true);
      set local role authenticated;
      select 'shown=' || coalesce(string_agg(p.k, ',' order by p.k), '') from public.promoted_jobs(60, null, null, 10) s join p on p.id = s.job_posting_id;
      rollback;`);
    expect(out.shown).toBe("future,nodate");
  });
});

describe.runIf(haveLocalDb())("0291: interview offers", () => {
  const offer = (when: When) => facts(`begin;
    ${P} ${orgSql(`QA interview ${randomUUID()}`)} ${internalSql("job", when)}
    insert into public.applications (user_id, job_posting_id, stage, source, applied_at) select '${owner.id}', id, 'applied', 'internal_apply', now() from p;
    create temp table made on commit drop as
      select c.* from p, lateral public.create_interview_offer('${owner.id}', (select id from public.applications where job_posting_id = p.id), 'video', null,
        jsonb_build_array(
          jsonb_build_object('starts_at', to_char((now() + interval '2 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'duration_minutes', 30),
          jsonb_build_object('starts_at', to_char((now() + interval '3 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'duration_minutes', 30))) c;
    select 'created=' || ok || ',' || outcome from made;
    select 'state=' || public.interview_offer_state(offer_id) from made where offer_id is not null;
    update public.job_postings set expires_at = now() - interval '1 minute' where id in (select id from p);
    select 'later=' || public.interview_offer_state(offer_id) from made where offer_id is not null;
    rollback;`);

  it.each(["past", "boundary"] as const)("cannot be created on a job that is %s", (when) => {
    expect(offer(when)).toEqual({ created: "false,job_not_open" });
  });

  it.each(["nodate", "future"] as const)("is created on a job with %s, and reads as closed once the date passes", (when) => {
    expect(offer(when)).toEqual({ created: "true,created", state: "open", later: "closed_job" });
  });
});

describe.runIf(haveLocalDb())("0291: duplicate postings", () => {
  /** External copies of one job (same company, title, location and text). Later `age` = older posting. */
  const copy = (company: string, key: string, age: number, when: When) => `
    with made as (
      insert into public.job_postings (source_type, company_name, title, location, description, dedup_fingerprint, status, posted_at, expires_at, external_source, external_url)
      values ('external', '${company}', 'Analyst', 'Lagos', repeat('The same long description of one job. ', 4), 'qa-${randomUUID()}', 'open', now() - interval '${age} days', ${DATES[when]},
              'schema-org:qa', 'https://example.com/${randomUUID()}')
      returning id)
    insert into p select '${key}', id from made;`;
  const state = `
    select 'hidden=' || coalesce(string_agg(p.k, ',' order by p.k) filter (where j.superseded_at is not null), '') from public.job_postings j join p using (id);`;
  const run = (body: (company: string) => string) => {
    const company = `QA Dup ${randomUUID()}`;
    return facts(`begin; ${P} ${body(company)} rollback;`);
  };

  it("an expired newer copy does not hide a live older one", () => {
    const out = run((c) => `${copy(c, "newer_expired", 1, "past")} ${copy(c, "older_live", 5, "future")}
      select 'applied=' || superseded || ',' || restored from public.apply_job_supersession(array['${c}']);
      ${state}`);
    expect(out).toEqual({ applied: "0,0", hidden: "" });
  });

  it("when the copy that was kept expires, the live copy it hid comes back on the next run, and stops pointing at it at once", () => {
    const out = run((c) => `${copy(c, "keeper", 1, "future")} ${copy(c, "loser", 5, "nodate")}
      select 'applied=' || superseded || ',' || restored from public.apply_job_supersession(array['${c}']);
      select 'target=' || coalesce((select k from p where id = public.superseded_job_target((select id from p where k = 'loser'))), 'none');
      update public.job_postings set expires_at = now() - interval '1 minute' where id in (select id from p where k = 'keeper');
      select 'targetAfter=' || coalesce((select k from p where id = public.superseded_job_target((select id from p where k = 'loser'))), 'none');
      select 'again=' || superseded || ',' || restored from public.apply_job_supersession(array['${c}']);
      ${state}`);
    expect(out).toEqual({ applied: "1,0", target: "keeper", targetAfter: "none", again: "0,1", hidden: "" });
  });

  it("an expired copy that was hidden stays hidden: it is not put back as if it were live", () => {
    const out = run((c) => `${copy(c, "keeper", 1, "future")} ${copy(c, "loser", 5, "future")}
      select 'applied=' || superseded || ',' || restored from public.apply_job_supersession(array['${c}']);
      update public.job_postings set expires_at = now() - interval '1 minute' where id in (select id from p where k = 'loser');
      select 'again=' || superseded || ',' || restored from public.apply_job_supersession(array['${c}']);
      ${state}`);
    expect(out).toEqual({ applied: "1,0", again: "0,0", hidden: "loser" });
  });
});

describe.runIf(haveLocalDb())("0291: claim candidates", () => {
  it("an expired external posting is not offered for claiming", () => {
    const company = `QA Claimable ${randomUUID()}`;
    const out = facts(`begin;
      ${P} ${orgSql(company)}
      ${ALL.map((w) => `with made as (insert into public.job_postings (source_type, company_name, title, description, dedup_fingerprint, status, expires_at, external_source, external_url)
        values ('external', '${company}', 'QA role', 'x', 'qa-${randomUUID()}', 'open', ${DATES[w]}, 'schema-org:qa', 'https://example.com/${randomUUID()}') returning id)
        insert into p select '${w}', id from made;`).join("")}
      select 'offered=' || coalesce(string_agg(p.k, ',' order by p.k), '') from public.job_posting_claim_candidates((select id from o)) c join p on p.id = c.id;
      rollback;`);
    expect(out.offered).toBe("future,nodate");
  });
});

describe.runIf(haveLocalDb())("0291: the callers still work through the API", () => {
  it("signed out: counts and the superseded-copy lookup; signed in: search, promoted jobs and claim candidates", async () => {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    expect((await anon().rpc("job_landing_facet_counts", { p_floor: since })).error).toBeNull();
    expect((await anon().rpc("superseded_job_target", { p_id: randomUUID() })).error).toBeNull();
    expect((await owner.client.rpc("search_job_postings", { p_query: "analyst", p_since: since })).error).toBeNull();
    expect((await owner.client.rpc("promoted_jobs", { p_min_score: 60 })).error).toBeNull();
    expect((await owner.client.rpc("job_posting_claim_candidates", { p_organization_id: randomUUID() })).error).toBeNull();
    expect((await admin.rpc("job_supersession_plan", { p_companies: ["nobody"] })).error).toBeNull();
  });
});

describe.runIf(haveLocalDb())("0291: the files", () => {
  const catalog = (tag: string) => `
    select '${tag}:' || p.oid::regprocedure || '=' || md5(pg_get_functiondef(p.oid)) || '|' || p.prosecdef || '|' || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
           || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|' || (position('job_posting_is_open' in p.prosrc) > 0)
    from pg_proc p where p.oid in (${FUNCTIONS.map((f) => `'${f}'::regprocedure`).join(", ") || "0"});`;

  it("cover the eleven functions, each now using the rule", () => {
    expect(FUNCTIONS).toHaveLength(11);
    const out = facts(catalog("now"));
    for (const [key, value] of Object.entries(out)) expect(value.endsWith("|true"), key).toBe(true);
  });

  it("roll back every function byte for byte, leaving signatures, owner, grants and settings as they were, and drop the rule last", () => {
    const rollback = read(ROLLBACK);
    const statements = rollback.replace(/^--.*$/gm, "").trim();
    expect(statements.endsWith("drop function public.job_posting_is_open(public.job_status, timestamptz);")).toBe(true);
    expect(rollback).not.toMatch(/cascade/i);
    const out = facts(`begin;
      ${catalog("with")}
      ${rollback}
      ${catalog("without")}
      select 'helper=' || (to_regprocedure('${HELPER}') is null);
      rollback;`);
    expect(out.helper).toBe("true");
    expect(Object.keys(out).filter((k) => k.startsWith("without:"))).toHaveLength(FUNCTIONS.length);
    for (const [key, value] of Object.entries(out)) {
      if (!key.startsWith("without:")) continue;
      const name = key.slice("without:".length);
      const [md5, ...rest] = value.split("|");
      const [, ...restWith] = out[`with:${name}`].split("|");
      expect(md5, name).toBe(BEFORE[name]);
      // Everything but the definition and whether it uses the rule is the same with and without the migration.
      expect(rest.slice(0, -1), name).toEqual(restWith.slice(0, -1));
      expect(rest.at(-1), name).toBe("false");
    }
  });

  it("the migration adds the rule first and only replaces functions otherwise", () => {
    const sql = read(MIGRATION).replace(/^--.*$/gm, "");
    expect(sql.indexOf("create function public.job_posting_is_open")).toBeGreaterThan(-1);
    expect(sql.indexOf("create function public.job_posting_is_open")).toBeLessThan(sql.indexOf("CREATE OR REPLACE FUNCTION"));
    expect(sql).not.toMatch(/\b(drop|alter|truncate|delete from)\b/i);
  });
});
