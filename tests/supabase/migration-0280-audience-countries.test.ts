/**
 * Migration 0280: an admin message can be aimed at a LIST of countries, including "No country set" and "Other".
 *
 * Replayed in the private scratch database (like every migration test of 0265 and 0273): the earlier migrations are applied as on disk, then fixtures, then 0280 as it is on disk, then the
 * assertions, and the transaction rolls back. The people and the expected answers are in tests/support/country-audience-cases.ts, which the test of the in-memory database shares.
 *
 * WHAT THE RULES ARE (docs and the plan reports/S3/2026-11-16-country-multiselect-plan-r2.md):
 *   - the old `country` key resolves exactly as before, including '' and 'other' selecting nobody;
 *   - `countries` is a list of 1 to 252 entries, each a listed name, "No country set" or "Other", matched case-insensitively and trimmed;
 *   - No country set: null or whitespace only. Other: not blank and not any of the 250 listed names (ALL of them, not only the ticked ones). Every person is in exactly one of the three groups;
 *   - all 252 entries therefore reach exactly the people the Everyone audience reaches.
 */
import { describe, expect, it } from "vitest";
import { MESSAGE_COUNTRY_ENTRIES } from "@/lib/admin/messages/countries";
import { A2, FIXTURES, M1, haveFile, personSql, probe, readMigration, readRollback, replay0265, rowsOf, scalar } from "./migration-0265-support";
import { OPERATORS, call, flag, ids, msg, P } from "./migration-0265-admin-support";
import { IN_AUDIENCE, LEGACY_CASES, LIST_CASES, REFUSED, ROWS, sqlText } from "../support/country-audience-cases";

const F0280 = "0280_admin_message_audience_countries.sql";
const R0280 = "0280_admin_message_audience_countries.rollback.sql";
const MIGRATION = readMigration(F0280);
const ROLLBACK = readRollback(R0280);

const idOf = (n: number) => P(n);
const set = (ns: readonly number[]) => (ns.length === 0 ? "none" : ns.map(idOf).sort().join(","));
const q = (s: string) => s.replace(/'/g, "''");
const json = (v: unknown) => q(JSON.stringify(v));

const people = ROWS.map((r) => [
  personSql(idOf(r.n), r.excluded === "qa" ? `p${r.n}@qa.example.test` : `p${r.n}@example.test`),
  `update public.profiles set country = ${sqlText(r.value)}${r.excluded === "deleting" ? ", deletion_requested_at = now()" : ""} where id = '${idOf(r.n)}';`,
].join("\n")).join("\n");

const resolve = (params: unknown) => ids(call.resolve("country", json(params), A2));
// The fixture persons and operators (FIXTURES, OPERATORS) have no country; they are set aside (deletion pending) so the only people in any audience are the table's.
const SET_ASIDE = `update public.profiles set deletion_requested_at = now() where id not in (${ROWS.map((r) => `'${idOf(r.n)}'`).join(", ")});`;
const POP = [FIXTURES, OPERATORS, flag("admin_messaging", true), people, SET_ASIDE].join("\n");

describe("the files exist", () => {
  it("0280 and its rollback are on disk", () => {
    expect(haveFile("migrations", F0280)).toBe(true);
    expect(haveFile("rollbacks", R0280)).toBe(true);
  });
});

describe("audiences by a list of countries", () => {
  const lines: string[] = [POP, MIGRATION];
  lines.push(...LIST_CASES.map((c, i) => scalar(`list_${i}`, resolve({ countries: c.countries }))));
  lines.push(...LEGACY_CASES.map((c, i) => scalar(`legacy_${i}`, resolve(c.params))));
  // all 252 entries against Everyone, and the three groups against each other
  lines.push(scalar("all_entries", resolve({ countries: MESSAGE_COUNTRY_ENTRIES })));
  lines.push(scalar("everyone", ids(call.resolve("everyone", "{}", A2))));
  lines.push(scalar("group_blank", resolve({ countries: ["No country set"] })));
  lines.push(scalar("group_other", resolve({ countries: ["Other"] })));
  lines.push(scalar("group_listed", resolve({ countries: MESSAGE_COUNTRY_ENTRIES.filter((e) => e !== "No country set" && e !== "Other") })));
  lines.push(scalar("groups_sum", `select (select count(*) from ${call.resolve("country", json({ countries: ["No country set"] }), A2)} s) + (select count(*) from ${call.resolve("country", json({ countries: ["Other"] }), A2)} s) + (select count(*) from ${call.resolve("country", json({ countries: MESSAGE_COUNTRY_ENTRIES.filter((e) => e !== "No country set" && e !== "Other") }), A2)} s)`));
  lines.push(scalar("everyone_count", `select count(*) from ${call.resolve("everyone", "{}", A2)} s`));
  lines.push(scalar("groups_overlap", `select count(*) from (select s from ${call.resolve("country", json({ countries: ["No country set"] }), A2)} s intersect select s from ${call.resolve("country", json({ countries: ["Other"] }), A2)} s) x`));
  const r = replay0265(lines.join("\n"));

  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it.each(LIST_CASES.map((c, i) => [c.name, i] as const))("%s", (_name, i) => expect(r.res[`list_${i}`]).toBe(set(LIST_CASES[i].expect)));
  it.each(LEGACY_CASES.map((c, i) => [c.name, i] as const))("%s", (_name, i) => expect(r.res[`legacy_${i}`]).toBe(set(LEGACY_CASES[i].expect)));

  it("all 252 entries reach exactly the people the Everyone audience reaches", () => {
    expect(r.res.all_entries).toBe(r.res.everyone);
    expect(r.res.all_entries).toBe(set(IN_AUDIENCE));
  });
  it("the three groups are disjoint and add up to Everyone", () => {
    expect(r.res.groups_overlap).toBe("0");
    expect(r.res.groups_sum).toBe(r.res.everyone_count);
    expect(r.res.group_blank).toBe(set(ROWS.filter((x) => !x.excluded && x.group === "blank").map((x) => x.n)));
    expect(r.res.group_other).toBe(set(ROWS.filter((x) => !x.excluded && x.group === "other").map((x) => x.n)));
    expect(r.res.group_listed).toBe(set(ROWS.filter((x) => !x.excluded && x.group === "listed").map((x) => x.n)));
  });
});

describe("what is refused", () => {
  const body = [POP, MIGRATION, ...REFUSED.map((c, i) => probe(`refused_${i}`, `select * from ${call.resolve("country", json(c.params), A2)}`, "22023"))].join("\n");
  const r = replay0265(body);
  it("ran", () => expect(r.ok, r.stderr).toBe(true));
  it.each(REFUSED.map((c, i) => [c.name, i] as const))("%s is refused (22023)", (_name, i) => expect(r.res[`refused_${i}`]).toBe("ok"));
});

describe("the table constraint", () => {
  const draft = (params: string) => `insert into public.admin_messages (id, created_by, created_by_email, kind, title, body, channels, segment_key, segment_params) values (gen_random_uuid(), '${A2}', 'a2@example.test', 'service_announcement', 'T', 'B', array['inapp'], 'country', '${q(params)}'::jsonb)`;
  const body = [
    FIXTURES,
    MIGRATION,
    rowsOf("ok_list", draft('{"countries":["Nigeria","Other"]}')),
    rowsOf("ok_legacy", draft('{"country":"Nigeria"}')),
    probe("not_array", draft('{"countries":"Nigeria"}'), "23514"),
    probe("unknown_key", draft('{"limit":5}'), "23514"),
    probe("not_object", draft("[1]"), "23514"),
  ].join("\n");
  const r = replay0265(body);
  it("accepts a list and the old key; refuses a non-array, an unknown key and a non-object", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.ok_list).toBe("1");
    expect(r.res.ok_legacy).toBe("1");
    expect(r.res.not_array).toBe("ok");
    expect(r.res.unknown_key).toBe("ok");
    expect(r.res.not_object).toBe("ok");
  });
});

describe("a message prepared before the migration", () => {
  const recipients = `select coalesce(string_agg(user_id::text, ',' order by user_id), 'none') from public.admin_message_recipients where message_id = '${M1}'`;
  const body = [
    POP,
    flag("notifications_master", true),
    msg(M1, { key: "country", params: '{"country":"Nigeria"}' }),
    scalar("prepared", `select ${call.prepare(M1, A2)}`),
    scalar("before", recipients),
    MIGRATION,
    scalar("after", recipients),
    scalar("again", resolve({ country: "Nigeria" })),
  ].join("\n");
  const r = replay0265(body);
  it("keeps its frozen recipients, and its old params still resolve the same", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.prepared).toBe("2");
    expect(r.res.after).toBe(r.res.before);
    expect(r.res.again).toBe(set([11, 12]));
  });
});

describe("what the migration leaves alone", () => {
  const FN = "public.resolve_admin_segment(text, jsonb, uuid)";
  const body = [
    FIXTURES,
    scalar("def_before", `select md5(pg_get_functiondef('${FN}'::regprocedure))`),
    MIGRATION,
    scalar("definer", `select prosecdef from pg_proc where oid = '${FN}'::regprocedure`),
    scalar("search_path", `select coalesce(array_to_string(proconfig, ','), 'none') from pg_proc where oid = '${FN}'::regprocedure`),
    scalar("service_role", `select has_function_privilege('service_role', '${FN}', 'execute')`),
    scalar("anon", `select has_function_privilege('anon', '${FN}', 'execute')`),
    scalar("authenticated", `select has_function_privilege('authenticated', '${FN}', 'execute')`),
    scalar("public", `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = '${FN}'::regprocedure and a.grantee = 0)`),
    scalar("def_after", `select md5(pg_get_functiondef('${FN}'::regprocedure))`),
    scalar("prepare_unchanged", "select md5(pg_get_functiondef('public.prepare_admin_message(uuid, uuid, integer)'::regprocedure))"),
  ].join("\n");
  const r = replay0265(body);
  it("keeps the function a security definer with an empty search path, executable by the service role only", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.definer).toBe("true");
    expect(r.res.search_path).toMatch(/search_path=""|search_path=\s*$/);
    expect(r.res.service_role).toBe("true");
    for (const k of ["anon", "authenticated", "public"]) expect(r.res[k], k).toBe("false");
    expect(r.res.def_after).not.toBe(r.res.def_before);
  });
});

describe("the 250 names inside the function are the app's list", () => {
  it("the array in the migration equals the countries the app offers, name for name", () => {
    const block = /v_listed\s+constant\s+text\[\]\s*:=\s*array\[([\s\S]*?)\];/.exec(MIGRATION);
    expect(block, "no v_listed array in the migration").not.toBeNull();
    const names = [...block![1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
    const app = MESSAGE_COUNTRY_ENTRIES.filter((e) => e !== "No country set" && e !== "Other");
    expect(names.length).toBe(250);
    expect([...names].sort()).toEqual([...app].sort());
  });
});

describe("the rollback", () => {
  const FN = "public.resolve_admin_segment(text, jsonb, uuid)";
  const def = `select md5(pg_get_functiondef('${FN}'::regprocedure))`;
  const check = "select pg_get_constraintdef(oid) from pg_constraint where conname = 'admin_messages_segment_params_check' and conrelid = 'public.admin_messages'::regclass";
  const body = [
    FIXTURES,
    scalar("def_old", def),
    scalar("check_old", check),
    MIGRATION,
    ROLLBACK,
    scalar("def_back", def),
    scalar("check_back", check),
    ROLLBACK, // runs twice
    scalar("def_twice", def),
  ].join("\n");
  const r = replay0265(body);
  it("restores the old function body and the old constraint, and can be run twice", () => {
    expect(r.ok, r.stderr).toBe(true);
    expect(r.res.def_back).toBe(r.res.def_old);
    expect(r.res.check_back).toBe(r.res.check_old);
    expect(r.res.def_twice).toBe(r.res.def_old);
  });

  const withRow = replay0265([
    FIXTURES,
    scalar("def_old", def),
    MIGRATION,
    `insert into public.admin_messages (id, created_by, created_by_email, kind, title, body, channels, segment_key, segment_params) values ('${M1}', '${A2}', 'a2@example.test', 'service_announcement', 'T', 'B', array['inapp'], 'country', '{"countries":["Nigeria"]}'::jsonb);`,
    ROLLBACK,
    scalar("def_back", def),
    scalar("check_kept", "select (pg_get_constraintdef(oid) like '%countries%')::text from pg_constraint where conname = 'admin_messages_segment_params_check' and conrelid = 'public.admin_messages'::regclass"),
    scalar("row_kept", `select count(*) from public.admin_messages where id = '${M1}'`),
  ].join("\n"));
  it("with a message that already uses a list: restores the function, keeps the wide constraint, deletes nothing", () => {
    expect(withRow.ok, withRow.stderr).toBe(true);
    expect(withRow.res.def_back).toBe(withRow.res.def_old);
    expect(withRow.res.check_kept).toBe("true");
    expect(withRow.res.row_kept).toBe("1");
  });
});
