/**
 * The admin-message audience keys live in several places that must agree. This test reads them all and fails when one drifts: the database constraint and the resolver's list and CASE
 * (read from the newest migration that defines each), the TypeScript list, the compose form's labels, the audience wording, and the fake database's resolver.
 *
 * It also pins what migration 0285 is allowed to change in the resolver: the body of 0285's resolve_admin_segment must be EXACTLY 0280's body with three edits (the key in the list, the
 * parameter rule for the key, the CASE arm for the key). The QA filter, the country rules and every other arm are therefore byte for byte what 0280 left, and the eligibility function
 * (which also excludes QA accounts) is not touched at all.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ADMIN_SEGMENT_KEYS } from "@/lib/notifications/contract";
import { FakeNotificationBackend } from "@/lib/notifications/fakes";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const MIGRATIONS = readdirSync(path.join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
const newest = (needle: RegExp) => [...MIGRATIONS].reverse().find((f) => needle.test(read(`supabase/migrations/${f}`)))!;
const quoted = (list: string) => [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
const set = (xs: string[]) => [...new Set(xs)].sort();
const KEYS = set([...ADMIN_SEGMENT_KEYS]);

const F0280 = "supabase/migrations/0280_admin_message_audience_countries.sql";
const F0285 = "supabase/migrations/0285_admin_message_test_accounts.sql";
const bodyOf = (sql: string) => {
  const start = sql.indexOf("as $segment$") + "as $segment$".length;
  return sql.slice(start, sql.indexOf("$segment$;", start));
};

describe("every place that lists the audience keys lists the same ones", () => {
  it("the database constraint (newest migration that defines it)", () => {
    const file = newest(/admin_messages_segment_key_check check \(segment_key in \(/);
    const list = new RegExp("admin_messages_segment_key_check check \\(segment_key in \\(([^)]*)\\)").exec(read(`supabase/migrations/${file}`))![1];
    expect(set(quoted(list)), file).toEqual(KEYS);
  });

  it("the resolver's allowed-key list and its CASE arms (newest migration that defines it)", () => {
    const file = newest(/function public\.resolve_admin_segment[\s\S]*p_key not in \(/);
    const body = bodyOf(read(`supabase/migrations/${file}`));
    expect(set(quoted(/p_key not in \(([^)]*)\)/.exec(body)![1])), `${file}: list`).toEqual(KEYS);
    expect(set([...body.matchAll(/^ {11}when '([a-z_]+)' then/gm)].map((m) => m[1])), `${file}: CASE arms`).toEqual(KEYS);
  });

  it("the compose form's labels and the audience wording (both are Records over the keys)", () => {
    const labels = /const SEGMENT_LABEL: Record<string, string> = \{([\s\S]*?)\n\};/.exec(read("src/components/admin/messages/compose-form.tsx"))![1];
    const words = /const SEGMENT_WORDS: Record<AdminSegmentKey, string> = \{([\s\S]*?)\n\};/.exec(read("src/lib/admin/messages/countries.ts"))![1];
    const keysOf = (block: string) => set([...block.matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]));
    expect(keysOf(labels)).toEqual(KEYS);
    expect(keysOf(words)).toEqual(KEYS);
  });

  it("the fake database resolves every key, and refuses one that is not in the list", async () => {
    const fake = new FakeNotificationBackend();
    const actor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    fake.addAdmin(actor, "operator@example.test", ["user_messaging"]);
    const params: Record<string, Record<string, unknown>> = { inactive_seekers: { days: 30 }, signed_up_since: { since: "2026-01-01" }, country: { countries: ["Nigeria"] } };
    for (const key of ADMIN_SEGMENT_KEYS) await expect(fake.resolveAdminSegment({ p_actor: actor, p_key: key, p_params: (params[key] ?? {}) as never }), key).resolves.toBeInstanceOf(Array);
    await expect(fake.resolveAdminSegment({ p_actor: actor, p_key: "not_a_key" as never, p_params: {} })).rejects.toThrow();
  });
});

describe("what migration 0285 may change in the resolver, and what it must leave alone", () => {
  const sql0280 = read(F0280);
  const sql0285 = read(F0285);

  it("its body is 0280's body with exactly three edits: the key in the list, the parameter rule, the CASE arm", () => {
    let expected = bodyOf(sql0280);
    const edit = (from: string, to: string) => {
      expect(expected.split(from), `0280 contains: ${from}`).toHaveLength(2);
      expected = expected.replace(from, to);
    };
    edit("'country', 'self_test')", "'country', 'self_test', 'test_accounts')");
    edit(
      "      v_country := lower(btrim(p_params ->> 'country'));\n    end if;\n  end if;\n",
      "      v_country := lower(btrim(p_params ->> 'country'));\n    end if;\n  elsif p_key = 'test_accounts' then\n    -- the audience is the owner's list and nothing else: no parameter of any kind may steer it\n    if p_params <> '{}'::jsonb then\n      raise exception 'invalid parameter' using errcode = '22023';\n    end if;\n  end if;\n",
    );
    edit(
      "           when 'self_test' then p.id = p_actor\n",
      "           when 'self_test' then p.id = p_actor\n           when 'test_accounts' then exists (select 1 from public.admin_test_accounts t where t.user_id = p.id)\n",
    );
    expect(bodyOf(sql0285)).toBe(expected);
  });

  it("the QA exclusion is still in the resolver, once, with no exemption for the new key", () => {
    const body = bodyOf(sql0285);
    expect(body.split("and not public.is_qa_account(p.email, p.first_name, p.last_name, p.referral_leaderboard_display_name)")).toHaveLength(2);
    expect(body).not.toMatch(/is_qa_account[^\n]*or[^\n]*test_accounts|test_accounts[^\n]*is_qa_account/);
  });

  it("the eligibility function (which also excludes QA accounts) is not replaced or even named by 0285", () => {
    expect(sql0285).not.toMatch(/admin_email_eligible_recipients/);
  });

  it("the segment_params constraint is 0280's text plus the one test_accounts clause, nothing else", () => {
    const inner = (sql: string) => /add constraint admin_messages_segment_params_check check \(([\s\S]*?)\n\);/.exec(sql)![1].replace(/\s+/g, " ").trim();
    expect(inner(sql0285)).toBe(`${inner(sql0280)} and (segment_key <> 'test_accounts' or segment_params = '{}'::jsonb)`);
  });

  it("the cap takes its own advisory lock key, not the mass-email one", () => {
    expect(sql0285).toContain("hashtextextended('admin_test_accounts_cap', 0)");
    expect(sql0285).not.toContain("mass_email_cap");
  });

  it("the only grant on the new table is SELECT for service_role, after everything is revoked; nothing is granted on its trigger function", () => {
    const code = sql0285.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    expect(code.match(/\bgrant\b[^;]*admin_test_accounts[^;]*;/gi)).toEqual(["grant select on table public.admin_test_accounts to service_role;"]);
    expect(code.indexOf("revoke all on table public.admin_test_accounts")).toBeLessThan(code.indexOf("grant select on table public.admin_test_accounts"));
    expect(sql0285).toMatch(/revoke all on table public\.admin_test_accounts from public, anon, authenticated, service_role;/);
    expect(sql0285).toMatch(/revoke all on function public\.admin_test_accounts_cap\(\) from public, anon, authenticated, service_role;/);
  });

  it("it refuses to run unless 0280 is already applied, and a rollback file exists", () => {
    expect(sql0285.indexOf("0280 must be applied first")).toBeGreaterThan(-1);
    expect(sql0285.indexOf("0280 must be applied first")).toBeLessThan(sql0285.indexOf("create table public.admin_test_accounts"));
    expect(read("supabase/rollbacks/0285_admin_message_test_accounts.rollback.sql").length).toBeGreaterThan(500);
  });
});
