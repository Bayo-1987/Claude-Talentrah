/**
 * The Role column and Role filter on /admin/people/signups (ADMIN-SIGNUPS-ROLE-1): the rules that need no database.
 *
 * WHAT A ROLE IS. There is no role column on a person. An EMPLOYER is someone with at least one `organization_members` row (any role inside the organisation); a SEEKER is everyone else, the exact complement. So a person who signed up
 * intending to hire but has no organisation yet is a Seeker here: nothing is stored that says "signed up as employer". This is the segment rule migration 0285 gives the admin messaging audiences ('seekers' / 'employers' in
 * the admin messaging segment resolver), and this page must not drift from it. That is pinned twice: by text in this file (cheap, no database) and by behaviour against the real resolver in people-signups-role.test.ts.
 *
 * NOTHING BELOW CONTAINS AN EMAIL-STYLE STRING: fixtures are plain words.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as signups from "@/lib/admin/people/signups";
import { NOTIFICATION_RPCS } from "@/lib/notifications/contract-db";
import { PAGE_SIZE, SIGNUP_COLUMNS, describeFilters, parseSignupListParams, toSignupRow } from "@/lib/admin/people/signups";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
/** Comments stripped and whitespace collapsed, so a pin cannot be satisfied (or broken) by a sentence about the code. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

describe("the Role filter value, as it arrives in the address bar", () => {
  it("reads 'seekers' and 'employers'", () => {
    expect(parseSignupListParams({ role: "seekers" }).role).toBe("seekers");
    expect(parseSignupListParams({ role: "employers" }).role).toBe("employers");
  });

  it("treats 'all', nothing, and anything else as All (no filter), never as an error", () => {
    for (const raw of ["all", "", "   ", undefined, "admins", "seeker", "employer", "1", "null", "%", "x=y", "a".repeat(500)]) {
      expect(parseSignupListParams({ role: raw }).role, `role=${String(raw)}`).toBeUndefined();
    }
  });

  it("is tolerant of case and spaces, like the email term, and takes the first of a repeated parameter", () => {
    expect(parseSignupListParams({ role: "  Employers " }).role).toBe("employers");
    expect(parseSignupListParams({ role: "SEEKERS" }).role).toBe("seekers");
    expect(parseSignupListParams({ role: ["seekers", "employers"] }).role).toBe("seekers");
  });

  it("does not disturb the other four parameters", () => {
    const spec = parseSignupListParams({ page: "3", email: "  ADA ", from: "2026-09-01", to: "2026-09-07", role: "employers" });
    expect(spec).toMatchObject({ page: 3, email: "ada", from: "2026-09-01", to: "2026-09-07", role: "employers" });
    const without = parseSignupListParams({ page: "3", email: "  ADA ", from: "2026-09-01", to: "2026-09-07" });
    expect({ ...spec, role: undefined }).toEqual({ ...without, role: undefined });
  });
});

describe("the audit row (people.listed) keeps every existing key and gains exactly one", () => {
  const EXISTING_KEYS = ["page", "page_size", "email_filter", "from", "to"] as const;

  it("with no Role filter: the five existing keys carry their old values, plus role_filter 'all'", () => {
    expect(describeFilters(parseSignupListParams({}))).toEqual({
      page: 1,
      page_size: PAGE_SIZE,
      email_filter: null,
      from: null,
      to: null,
      role_filter: "all",
    });
  });

  it("with every filter: the old keys keep their old values and the new key says which role", () => {
    const detail = describeFilters(parseSignupListParams({ page: "2", email: "ada", from: "2026-09-01", to: "2026-09-07", role: "seekers" }));
    expect(detail).toEqual({ page: 2, page_size: PAGE_SIZE, email_filter: "ada", from: "2026-09-01", to: "2026-09-07", role_filter: "seekers" });
    expect(Object.keys(detail).sort()).toEqual([...EXISTING_KEYS, "role_filter"].sort());
  });

  it("the new key is an enum of three words and nothing else: hostile input cannot reach the log through it", () => {
    for (const raw of ["employers", "seekers", "all", "someone's name", "x=y", "a".repeat(400), undefined]) {
      const value = describeFilters(parseSignupListParams({ role: raw })).role_filter;
      expect(["all", "seekers", "employers"], `role=${String(raw)} -> ${String(value)}`).toContain(value);
    }
  });
});

describe("the label", () => {
  it("a person with a membership is an Employer, a person without one is a Seeker", () => {
    expect(signups.roleOf(true)).toBe("employer");
    expect(signups.roleOf(false)).toBe("seeker");
  });

  it("the words on screen are 'Employer' and 'Seeker'", () => {
    expect(signups.ROLE_LABEL).toEqual({ employer: "Employer", seeker: "Seeker" });
  });

  it("is attached beside the existing projection, which is unchanged: nine fields, no role inside it", () => {
    const row = toSignupRow({ id: "u1", email: "address-text", first_name: "Ada", last_name: "Okafor", country: "NG", created_at: "2026-09-01T10:00:00.000Z", credits_balance: 12, market_segment: "local", referred_by: null });
    expect(Object.keys(row).sort()).toEqual(
      ["country", "createdAt", "creditsBalance", "email", "id", "marketSegment", "name", "referredBy", "referredByEmail"].sort(),
    );
    const listed = signups.withRole(row, new Set(["u1"]));
    expect(listed).toEqual({ ...row, role: "employer" });
    expect(signups.withRole(row, new Set()).role).toBe("seeker");
  });
});

describe("no new profiles column is read", () => {
  it("the read whitelist is exactly what it was", () => {
    expect(SIGNUP_COLUMNS).toBe("id, email, first_name, last_name, country, created_at, credits_balance, market_segment, referred_by");
  });
});

describe("this page's definition and the 0285 segment rule are the same rule", () => {
  const SQL = code(read("supabase/migrations/0285_admin_message_test_accounts.sql"));
  const QUERIES = code(read("src/lib/admin/people/queries.ts"));

  it("0285 says: seekers have NO membership of any role, employers have at least one", () => {
    expect(SQL).toContain("when 'seekers' then not exists (select 1 from public.organization_members m where m.user_id = p.id)");
    expect(SQL).toContain("when 'employers' then exists (select 1 from public.organization_members m where m.user_id = p.id)");
  });

  it("the page asks the same question of the same table and column, and puts no condition on the membership's own role", () => {
    // Employers: people who have at least one membership row (an inner embed returns each person once however many organisations they belong to).
    expect(QUERIES).toContain("organization_members!inner(user_id)");
    // Seekers: people who have none (a left embed that is empty).
    expect(QUERIES).toContain("organization_members!left(user_id)");
    expect(QUERIES).toContain('.is("organization_members", null)');
    // The label: one read of the membership table, by user id, with no filter on `role` (an 'owner' and an 'admin' are both Employers, as in 0285).
    expect(QUERIES).toContain('.from("organization_members")');
    expect(QUERIES).toMatch(/\.select\("user_id"\)\s*\.in\("user_id"/);
    expect(QUERIES).not.toMatch(/organization_members[^;]*\.eq\("role"/);
    expect(SQL).not.toMatch(/when 'employers' then exists \(select 1 from public\.organization_members m where m\.user_id = p\.id and m\.role/);
  });

  it("does not reuse the admin nav's function, which pages differently and drops accounts this page lists", () => {
    expect(code(read("src/app/admin/(protected)/people/signups/page.tsx"))).not.toContain(NOTIFICATION_RPCS.resolveAdminSegment);
    expect(QUERIES).not.toContain(NOTIFICATION_RPCS.resolveAdminSegment);
  });
});
