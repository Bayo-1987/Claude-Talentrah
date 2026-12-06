/**
 * Migration 0285: an admin message can be aimed at the owner's own short list of test accounts (public.admin_test_accounts, at most five).
 *
 * Same harness as the 0280 test: the earlier migrations (0265, 0273, 0280) are replayed as on disk in a PRIVATE scratch database, then fixtures, then 0285 as it is on disk, then the
 * assertions, and the transaction rolls back. Nothing here touches the shared database, so no row is ever left in admin_test_accounts; each block starts from a table the test itself
 * asserts is empty. The one thing a rolled-back transaction cannot show is two sessions racing for the last slot, so that block builds its OWN scratch database with the migrations
 * committed, runs two real sessions against it, and drops it in afterAll (also when a test failed). People are invented: ids from the fixtures and addresses under example.test.
 *
 * The scratch database is a stand-in for the parts of the real schema the migration points at (see SCRATCH_BOOTSTRAP): profiles, auth.users, the QA test as a stub, the platform's default
 * privileges (which hand every new table to the three roles, so a missing revoke shows). It is not the real schema.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { A2, F0265, F0273, FIXTURES, M1, M2, SCRATCH_BOOTSTRAP, asRole, haveFile, personSql, probe, readMigration, readRollback, replay0265, rowsOf, scalar } from "./migration-0265-support";
import { OPERATORS, call, flag, ids, M3, M4, M5, M6, msg, P } from "./migration-0265-admin-support";
import { createN1Scratch, dropN1Scratch, newScratchName, requireN1Db, runN1ScratchSql, runN1Sql } from "./migration-0265-local-db";
import { localDbContainer } from "../support/local-psql";

const F0280 = "0280_admin_message_audience_countries.sql";
const F0285 = "0285_admin_message_test_accounts.sql";
const R0285 = "0285_admin_message_test_accounts.rollback.sql";
const M0280 = readMigration(F0280);
const M0285 = readMigration(F0285);
const ROLLBACK = readRollback(R0285);

const T = "public.admin_test_accounts";
const CAP_FN = "public.admin_test_accounts_cap()";
const RESOLVER = "public.resolve_admin_segment(text, jsonb, uuid)";
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const person = (n: number, email = `s5ta-${n}@example.test`) => personSql(P(n), email);
const persons = (...ns: number[]) => ns.map((n) => person(n)).join("\n");
const listed = (...ns: number[]) => `insert into ${T} (user_id) values ${ns.map((n) => `('${P(n)}')`).join(", ")};`;
const count = (table = T) => `select count(*) from ${table}`;
const set = (ns: readonly number[]) => (ns.length === 0 ? "none" : ns.map((n) => P(n)).sort().join(","));
const BEFORE_0285 = [FIXTURES, OPERATORS, flag("admin_messaging", true), M0280].join("\n");
const BASE = [BEFORE_0285, M0285].join("\n");

describe("the files exist", () => {
  it("0285 and its rollback are on disk", () => {
    expect(haveFile("migrations", F0285)).toBe(true);
    expect(haveFile("rollbacks", R0285)).toBe(true);
  });
});

describe("the service key can read the table and nothing else; nobody can change it or reach its trigger function", () => {
  const GRANTEES = ["public", "anon", "authenticated", "service_role"] as const;
  const oid = (g: string) => (g === "public" ? "0" : `(select r.oid from pg_roles r where r.rolname = '${g}')`);
  const ROLES = ["anon", "authenticated", "service_role"] as const;
  const lines: string[] = [BASE, persons(1)];
  for (const g of GRANTEES) {
    // every privilege the grantee holds on the table, sorted and joined: 'SELECT' for service_role, 'none' for the rest
    lines.push(scalar(`tbl_${g}`, `select coalesce(string_agg(a.privilege_type, ',' order by a.privilege_type), 'none') from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = '${T}'::regclass and a.grantee = ${oid(g)}`));
    lines.push(scalar(`fn_${g}`, `select count(*) from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = '${CAP_FN}'::regprocedure and a.grantee = ${oid(g)}`));
  }
  lines.push(scalar("rls", `select relrowsecurity from pg_class where oid = '${T}'::regclass`));
  lines.push(scalar("policies", `select count(*) from pg_policy where polrelid = '${T}'::regclass`));
  for (const role of ROLES) {
    lines.push(
      asRole(role, [
        // the one allowed read: service_role gets the (empty) list back; anon and authenticated are refused
        role === "service_role" ? scalar(`${role}_select`, count()) : probe(`${role}_select`, `select * from ${T}`, "42501"),
        probe(`${role}_insert`, `insert into ${T} (user_id) values ('${P(1)}')`, "42501"),
        probe(`${role}_update`, `update ${T} set added_at = now()`, "42501"),
        probe(`${role}_delete`, `delete from ${T}`, "42501"),
        probe(`${role}_truncate`, `truncate ${T}`, "42501"),
        probe(`${role}_cap_fn`, `select ${CAP_FN}`, "42501"),
      ]),
    );
  }
  lines.push(scalar("still_empty", count()));
  const r = replay0265(lines.join("\n"));

  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("service_role holds SELECT on the table and nothing else (aclexplode)", () => {
    expect(r.res.tbl_service_role).toBe("SELECT");
  });
  it.each(["public", "anon", "authenticated"] as const)("%s holds no privilege on the table (empty aclexplode)", (g) => {
    expect(r.res[`tbl_${g}`]).toBe("none");
  });
  it.each(GRANTEES)("%s holds no privilege on the cap function (empty aclexplode)", (g) => {
    expect(r.res[`fn_${g}`]).toBe("0");
  });
  it("row level security is on and there is no policy", () => {
    expect(r.res.rls).toBe("true");
    expect(r.res.policies).toBe("0");
  });
  it("as service_role, select is allowed (an empty list reads as zero rows)", () => {
    expect(r.res.service_role_select).toBe("0");
  });
  it.each(["anon", "authenticated"] as const)("as %s, select is refused (42501)", (role) => {
    expect(r.res[`${role}_select`], `${role} select`).toBe("ok");
  });
  it.each(ROLES)("as %s, insert, update, delete, truncate and the cap function are refused (42501) and the table stays empty", (role) => {
    for (const op of ["insert", "update", "delete", "truncate", "cap_fn"]) expect(r.res[`${role}_${op}`], `${role} ${op}`).toBe("ok");
    expect(r.res.still_empty).toBe("0");
  });
});

describe("the way the API reaches the table: the service key reads the list and a write is refused", () => {
  // PostgREST runs each request as the role in the token, with the claims set for the transaction; this does the same on a table that holds two listed accounts.
  const claims = `select set_config('request.jwt.claims', '{"role":"service_role"}', true);`;
  const r = replay0265(
    [
      BASE,
      persons(1, 2, 3),
      listed(1, 2),
      asRole("service_role", [
        claims,
        scalar("api_count", count()),
        scalar("api_ids", `select string_agg(user_id::text, ',' order by user_id) from ${T}`),
        scalar("api_filtered", `select count(*) from ${T} where user_id = '${P(2)}'`),
        probe("api_insert", `insert into ${T} (user_id) values ('${P(3)}')`, "42501"),
        probe("api_update", `update ${T} set added_at = now()`, "42501"),
        probe("api_delete", `delete from ${T} where user_id = '${P(1)}'`, "42501"),
      ]),
      scalar("after_count", count()),
      scalar("after_ids", `select string_agg(user_id::text, ',' order by user_id) from ${T}`),
    ].join("\n"),
  );

  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("a select as service_role returns the listed rows, whole and filtered", () => {
    expect(r.res.api_count).toBe("2");
    expect(r.res.api_ids).toBe(set([1, 2]));
    expect(r.res.api_filtered).toBe("1");
  });
  it("an insert, an update and a delete as service_role are refused (42501)", () => {
    for (const op of ["insert", "update", "delete"]) expect(r.res[`api_${op}`], op).toBe("ok");
  });
  it("the list is exactly what it was before the refused writes", () => {
    expect(r.res.after_count).toBe("2");
    expect(r.res.after_ids).toBe(set([1, 2]));
  });
});

describe("the cap of five", () => {
  const body = [
    BASE,
    persons(1, 2, 3, 4, 5, 6, 7),
    scalar("empty_at_start", count()),
    // six rows in ONE statement: each row sees the rows before it, so the sixth is refused and the whole statement writes nothing
    rowsOf("six_in_one", `insert into ${T} (user_id) select id from public.profiles where id in (${[1, 2, 3, 4, 5, 6].map((n) => `'${P(n)}'`).join(", ")}) order by id`),
    scalar("after_six_in_one", count()),
    ...[1, 2, 3, 4, 5].map((n) => rowsOf(`accepted_${n}`, `insert into ${T} (user_id) values ('${P(n)}')`)),
    scalar("after_five", count()),
    probe("sixth_refused", `insert into ${T} (user_id) values ('${P(6)}')`, "23514"),
    scalar("after_sixth", count()),
    // five in one statement is fine
    `delete from ${T};`,
    rowsOf("five_in_one", `insert into ${T} (user_id) select id from public.profiles where id in (${[1, 2, 3, 4, 5].map((n) => `'${P(n)}'`).join(", ")})`),
    scalar("after_five_in_one", count()),
  ].join("\n");
  const r = replay0265(body);
  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("the table is empty at the start", () => expect(r.res.empty_at_start).toBe("0"));
  it("six in ONE statement are refused (23514) and zero rows are written", () => {
    expect(r.res.six_in_one).toBe("ERR 23514");
    expect(r.res.after_six_in_one).toBe("0");
  });
  it("five are accepted one by one, and the sixth is refused (23514) leaving five", () => {
    for (const n of [1, 2, 3, 4, 5]) expect(r.res[`accepted_${n}`], `row ${n}`).toBe("1");
    expect(r.res.after_five).toBe("5");
    expect(r.res.sixth_refused).toBe("ok");
    expect(r.res.after_sixth).toBe("5");
  });
  it("five in one statement are accepted", () => {
    expect(r.res.five_in_one).toBe("5");
    expect(r.res.after_five_in_one).toBe("5");
  });
});

describe("two sessions racing for the last slot", () => {
  let db = "";
  const sessionA = { done: Promise.resolve() };
  let marker = "";
  beforeAll(() => {
    requireN1Db();
    db = newScratchName();
    createN1Scratch(db, SCRATCH_BOOTSTRAP);
    const build = [
      "begin;",
      readMigration(F0265),
      haveFile("migrations", F0273) ? readMigration(F0273) : "",
      M0280,
      M0285,
      persons(1, 2, 3, 4, 5, 6),
      "commit;",
    ].join("\n");
    const r = runN1ScratchSql(db, build);
    if (!r.ok) throw new Error(`race scratch: ${r.stderr.split("\n").find((l) => /ERROR/.test(l)) ?? "build failed"}`);
    const seed = runN1ScratchSql(db, `${listed(1, 2, 3, 4)}`);
    if (!seed.ok) throw new Error("race scratch: could not list four accounts");
  }, 300_000);
  afterAll(() => {
    if (db) dropN1Scratch(db);
  }, 300_000);

  it("with four listed, two sessions inserting one each: one is accepted, the other is refused (23514), and the final count is five", async () => {
    marker = `s5ta_${Math.random().toString(36).slice(2, 10)}`;
    // Session A inserts the fifth and holds its transaction open (so its row is not yet visible to anyone else) while session B tries the sixth.
    const script = `begin; insert into ${T} (user_id) values ('${P(5)}'); select pg_sleep(4) /* ${marker} */; commit;`;
    sessionA.done = new Promise<void>((resolve) => execFile("docker", ["exec", "-i", localDbContainer(), "psql", "-U", "postgres", "-d", db, "-X", "-c", script], () => resolve()));
    const until = Date.now() + 30_000;
    for (;;) {
      const r = runN1Sql(`select count(*) from pg_stat_activity where wait_event = 'PgSleep' and query like '%${marker}%' and pid <> pg_backend_pid();`);
      if (r.ok && Number(r.stdout.trim()) >= 1) break;
      if (Date.now() > until) throw new Error("session A never reached its sleep");
      await new Promise((res) => setTimeout(res, 100));
    }
    const t0 = Date.now();
    const b = runN1ScratchSql(db, `insert into ${T} (user_id) values ('${P(6)}');`);
    const waitedMs = Date.now() - t0;
    await sessionA.done;
    // B had to wait for A's lock: it came back only after A committed, and then it counted A's row
    expect(waitedMs, "session B did not wait for session A").toBeGreaterThan(1500);
    expect(b.ok, "session B should have been refused").toBe(false);
    expect(b.stderr).toContain("23514");
    const final = runN1ScratchSql(db, `${count()};`);
    expect(final.stdout.trim()).toBe("5");
  });
});

describe("the resolver on real rows", () => {
  const QA = "s5ta-2@qa.example.test";
  const body = [
    BASE,
    person(1),
    person(2, QA),
    persons(3, 4, 5, 6),
    `update public.profiles set deletion_requested_at = now() where id = '${P(3)}';`,
    // set the fixtures aside so the only people anywhere are the invented ones
    `update public.profiles set deletion_requested_at = now() where id in (select id from public.profiles where email like '%@example.test' and id not in (${[1, 2, 3, 4, 5, 6].map((n) => `'${P(n)}'`).join(", ")}));`,
    scalar("empty_at_start", count()),
    scalar("empty_list", ids(call.resolve("test_accounts", "{}", A2))),
    scalar("empty_list_count", count(call.resolve("test_accounts", "{}", A2) + " s")),
    // listed: 5 (inserted first), 1, 2 (a QA account), 3 (deleting); not listed: 4, 6. Reached: 1 and 5, in id order.
    listed(5),
    listed(1, 2, 3),
    scalar("audience", ids(call.resolve("test_accounts", "{}", A2))),
    ...[
      ["days", '{"days":30}'],
      ["since", '{"since":"2026-01-01"}'],
      ["country", '{"country":"Nigeria"}'],
      ["countries", '{"countries":["Nigeria"]}'],
      ["unknown", '{"x":1}'],
    ].map(([n, p]) => probe(`param_${n}`, `select * from ${call.resolve("test_accounts", p, A2)}`, "22023")),
    probe("null_params", `select * from ${call.resolve("test_accounts", null, A2)}`, "22023"),
    // the QA exclusion is the resolver's, for every key: the QA person is on the list and is not reached
    scalar("qa_is_listed", `select count(*) from ${T} where user_id = '${P(2)}'`),
    // deleting a profile cascades out of the list and frees the slot
    `delete from ${T};`,
    listed(1, 2, 3, 4, 5),
    scalar("full", count()),
    `delete from auth.users where id = '${P(1)}';`,
    scalar("after_profile_delete", count()),
    scalar("profile_gone", `select count(*) from public.profiles where id = '${P(1)}'`),
    rowsOf("slot_free", `insert into ${T} (user_id) values ('${P(6)}')`),
    scalar("full_again", count()),
    probe("full_refuses", `insert into ${T} (user_id) values ('${P(1)}')`, "23503"),
    `delete from ${T};`,
    scalar("empty_again", ids(call.resolve("test_accounts", "{}", A2))),
    scalar("empty_again_count", count(call.resolve("test_accounts", "{}", A2) + " s")),
  ].join("\n");
  const r = replay0265(body);
  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("the table is empty at the start, and an empty list reaches nobody", () => {
    expect(r.res.empty_at_start).toBe("0");
    expect(r.res.empty_list).toBe("none");
    expect(r.res.empty_list_count).toBe("0");
    expect(r.res.empty_again).toBe("none");
    expect(r.res.empty_again_count).toBe("0");
  });
  it("reaches only the listed people, in id order, leaving out a QA account and a pending deletion", () => {
    expect(r.res.qa_is_listed).toBe("1");
    expect(r.res.audience).toBe(set([1, 5]));
  });
  it.each(["days", "since", "country", "countries", "unknown"])("a parameter (%s) is refused (22023)", (n) => expect(r.res[`param_${n}`]).toBe("ok"));
  it("a null parameter object is refused (22023)", () => expect(r.res.null_params).toBe("ok"));
  it("deleting a profile takes it off the list and frees the slot", () => {
    expect(r.res.full).toBe("5");
    expect(r.res.profile_gone).toBe("0");
    expect(r.res.after_profile_delete).toBe("4");
    expect(r.res.slot_free).toBe("1");
    expect(r.res.full_again).toBe("5");
  });
});

describe("the resolver returns listed people in id order", () => {
  const body = [BASE, persons(1, 2, 3, 4), `update public.profiles set deletion_requested_at = now() where id not in (${[1, 2, 3, 4].map((n) => `'${P(n)}'`).join(", ")});`, listed(4), listed(2), listed(3), scalar("audience", ids(call.resolve("test_accounts", "{}", A2)))].join("\n");
  const r = replay0265(body);
  it("inserted 4, 2, 3 and returned 2, 3, 4", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.audience).toBe(set([2, 3, 4]));
  });
});

describe("the QA exclusion still applies to a listed account", () => {
  const body = [BASE, person(1, "s5ta-1@qa.example.test"), person(2), `update public.profiles set deletion_requested_at = now() where id not in ('${P(1)}', '${P(2)}');`, listed(1, 2), scalar("audience", ids(call.resolve("test_accounts", "{}", A2)))].join("\n");
  const r = replay0265(body);
  it("a QA-flagged account on the list is not reached; the ordinary one is", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.audience).toBe(set([2]));
  });
});

describe("admin_messages.segment_params for the new key and the old ones", () => {
  const body = [
    BASE,
    probe("ta_with_days", msg(M1, { key: "test_accounts", params: '{"days":30}' }), "23514"),
    probe("ta_with_countries", msg(M2, { key: "test_accounts", params: '{"countries":["Nigeria"]}' }), "23514"),
    probe("ta_with_country", msg(M2, { key: "test_accounts", params: '{"country":"Nigeria"}' }), "23514"),
    rowsOf("ta_no_params", msg(M3, { key: "test_accounts" })),
    rowsOf("country_list_ok", msg(M4, { key: "country", params: '{"countries":["Nigeria","Other"]}' })),
    rowsOf("country_legacy_ok", msg(M5, { key: "country", params: '{"country":"Nigeria"}' })),
    probe("country_not_array", msg(M6, { key: "country", params: '{"countries":"Nigeria"}' }), "23514"),
    probe("unknown_key", msg(M6, { key: "bogus" }), "23514"),
    probe("unknown_param", msg(M6, { key: "everyone", params: '{"limit":5}' }), "23514"),
    scalar("key_check", "select (pg_get_constraintdef(oid) like '%test_accounts%')::text from pg_constraint where conname = 'admin_messages_segment_key_check' and conrelid = 'public.admin_messages'::regclass"),
  ].join("\n");
  const r = replay0265(body);
  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("a test_accounts message with any parameter is refused (23514); with none it is accepted", () => {
    for (const n of ["ta_with_days", "ta_with_countries", "ta_with_country"]) expect(r.res[n], n).toBe("ok");
    expect(r.res.ta_no_params).toBe("1");
    expect(r.res.key_check).toBe("true");
  });
  it("the countries parameters are unchanged: a list and the old key are accepted, a non-array, an unknown key and an unknown parameter are refused", () => {
    expect(r.res.country_list_ok).toBe("1");
    expect(r.res.country_legacy_ok).toBe("1");
    for (const n of ["country_not_array", "unknown_key", "unknown_param"]) expect(r.res[n], n).toBe("ok");
  });
});

describe("the 0285 guard", () => {
  const WITHOUT_COUNTRIES = `alter table public.admin_messages drop constraint admin_messages_segment_params_check;
alter table public.admin_messages add constraint admin_messages_segment_params_check check (jsonb_typeof(segment_params) = 'object' and (segment_params - array['days', 'since', 'country']) = '{}'::jsonb);`;
  const body = [
    BEFORE_0285,
    WITHOUT_COUNTRIES,
    scalar("refused", `select pg_temp.errtext(${q(M0285)})`),
    scalar("table_absent", `select to_regclass('${T}') is null`),
  ].join("\n");
  const r = replay0265(body);
  it("refuses to run when the params constraint does not allow countries, and creates nothing", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.refused).toContain("0280 must be applied first");
    expect(r.res.table_absent).toBe("true");
  });
});

describe("the rollback", () => {
  const prosrc = `select md5(p.prosrc) from pg_proc p where p.oid = '${RESOLVER}'::regprocedure`;
  const constraint = (name: string) => `select pg_get_constraintdef(oid) from pg_constraint where conname = '${name}' and conrelid = 'public.admin_messages'::regclass`;
  const state = (tag: string) => [
    scalar(`src_${tag}`, prosrc),
    scalar(`params_${tag}`, constraint("admin_messages_segment_params_check")),
    scalar(`key_${tag}`, constraint("admin_messages_segment_key_check")),
    scalar(`table_${tag}`, `select to_regclass('${T}') is not null`),
    scalar(`fn_${tag}`, `select to_regprocedure('${CAP_FN}') is not null`),
  ];
  const body = [
    BEFORE_0285,
    ...state("0280"),
    M0285,
    ...state("0285"),
    // a message that uses the key blocks the rollback, which then changes nothing
    msg(M1, { key: "test_accounts" }),
    scalar("blocked", `select pg_temp.errtext(${q(ROLLBACK)})`),
    ...state("blocked"),
    `delete from public.admin_messages where id = '${M1}';`,
    ROLLBACK,
    ...state("back"),
    scalar("service_exec", `select has_function_privilege('service_role', '${RESOLVER}', 'execute')`),
    scalar("anon_exec", `select has_function_privilege('anon', '${RESOLVER}', 'execute')`),
    scalar("authenticated_exec", `select has_function_privilege('authenticated', '${RESOLVER}', 'execute')`),
    ROLLBACK, // a second run
    ...state("twice"),
  ].join("\n");
  const r = replay0265(body);
  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it("0285 really changed the resolver, both constraints, and added the table and its function", () => {
    expect(r.res.src_0285).not.toBe(r.res.src_0280);
    expect(r.res.params_0285).not.toBe(r.res.params_0280);
    expect(r.res.key_0285).not.toBe(r.res.key_0280);
    expect(r.res.table_0285).toBe("true");
    expect(r.res.fn_0285).toBe("true");
  });
  it("restores 0280's resolver byte for byte (prosrc), both constraints, and drops the table and the trigger function", () => {
    expect(r.res.src_back).toBe(r.res.src_0280);
    expect(r.res.params_back).toBe(r.res.params_0280);
    expect(r.res.key_back).toBe(r.res.key_0280);
    expect(r.res.table_back).toBe("false");
    expect(r.res.fn_back).toBe("false");
    expect(r.res.service_exec).toBe("true");
    expect(r.res.anon_exec).toBe("false");
    expect(r.res.authenticated_exec).toBe("false");
  });
  it("refuses while a message uses the key, and then changes nothing", () => {
    expect(r.res.blocked).toContain("a message uses the test_accounts audience");
    expect(r.res.src_blocked).toBe(r.res.src_0285);
    expect(r.res.params_blocked).toBe(r.res.params_0285);
    expect(r.res.key_blocked).toBe(r.res.key_0285);
    expect(r.res.table_blocked).toBe("true");
  });
  it("a second run is a no-op", () => {
    for (const k of ["src", "params", "key", "table", "fn"]) expect(r.res[`${k}_twice`], k).toBe(r.res[`${k}_back`]);
  });
});

describe("a message for this audience", () => {
  const body = [
    BASE,
    flag("notifications_master", true),
    // nobody is listed: Prepare freezes an audience of zero
    msg(M1, { key: "test_accounts" }),
    scalar("empty_at_start", count()),
    scalar("prepared_zero", `select ${call.prepare(M1, A2)}`),
    scalar("status_zero", `select status from public.admin_messages where id = '${M1}'`),
    scalar("audience_zero", `select audience_count from public.admin_messages where id = '${M1}'`),
    scalar("rows_zero", `select count(*) from public.admin_message_recipients where message_id = '${M1}'`),
  ].join("\n");
  const r = replay0265(body);
  it("Prepare with nobody listed freezes an audience of 0 and the status is prepared", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.empty_at_start).toBe("0");
    expect(r.res.prepared_zero).toBe("0");
    expect(r.res.status_zero).toBe("prepared");
    expect(r.res.audience_zero).toBe("0");
    expect(r.res.rows_zero).toBe("0");
  });
});

describe("the mass-email claim cap still binds this audience", () => {
  const claim = (name: string, user: string, subject: string) =>
    `select 'R|${name}|' || (select case when c.id is null then 'null' else 'id' end || '/' || coalesce(c.refused, '-') from public.claim_notification(p_user => '${user}', p_kind => 'admin_message', p_subject => '${subject}', p_channel => 'email') c);`;
  const body = [
    BASE,
    flag("notifications_master", true),
    persons(1, 2, 3),
    `update public.profiles set deletion_requested_at = now() where id not in (${[1, 2, 3].map((n) => `'${P(n)}'`).join(", ")});`,
    listed(1, 2, 3),
    msg(M1, { key: "test_accounts" }),
    scalar("prepared", `select ${call.prepare(M1, A2)}`),
    scalar("recipients", `select coalesce(string_agg(user_id::text, ',' order by user_id), 'none') from public.admin_message_recipients where message_id = '${M1}'`),
    "update public.notification_settings set int_value = 2 where key = 'mass_email_cap_24h';",
    "update public.notification_settings set int_value = 100 where key = 'mass_email_ceiling_month';",
    claim("claim_1", P(1), M1),
    claim("claim_2", P(2), M1),
    claim("claim_3", P(3), M1),
  ].join("\n");
  const r = replay0265(body);
  it("the listed three are the audience, and with the 24-hour cap at two the third claim is refused", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.prepared).toBe("3");
    expect(r.res.recipients).toBe(set([1, 2, 3]));
    expect(r.res.claim_1).toBe("id/-");
    expect(r.res.claim_2).toBe("id/-");
    expect(r.res.claim_3).toBe("null/cap_24h");
  });
});
