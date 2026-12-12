/**
 * Does listSignups put the Role filter and the Role label onto the queries it says it does? (ADMIN-SIGNUPS-ROLE-1)
 *
 * The same stand-in the sibling people-query-composition.test.ts uses: a recording client. It proves the builder is DRIVEN correctly (which select string, which filter, how many reads, on which ids); it cannot prove Postgres
 * answers correctly. That half is people-signups-role.test.ts, which runs the same calls against the real database.
 *
 * NO EMAIL-STYLE STRING appears below: fixtures are plain words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Recorded {
  table: string;
  select?: [string, unknown];
  calls: Array<[string, unknown[]]>;
}

const recorded: Recorded[] = [];
let mainRows: Record<string, unknown>[] = [];
let mainCount = 0;
let referrerRows: { id: string; email: string }[] = [];
let memberRows: { user_id: string }[] = [];
let memberError: { message: string } | null = null;

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    from(table: string) {
      const entry: Recorded = { table, calls: [] };
      recorded.push(entry);
      const chain: Record<string, unknown> = {
        select(cols: string, opts?: unknown) {
          entry.select = [cols, opts];
          return chain;
        },
        then(resolve: (v: unknown) => void) {
          // Answered by TABLE, because the membership read and the referrer read both use .in().
          if (table === "organization_members") {
            return Promise.resolve(memberError ? { data: null, error: memberError } : { data: memberRows, error: null }).then(resolve);
          }
          const isReferrerLookup = entry.calls.some(([m]) => m === "in");
          return Promise.resolve(
            isReferrerLookup ? { data: referrerRows, error: null, count: referrerRows.length } : { data: mainRows, error: null, count: mainCount },
          ).then(resolve);
        },
      };
      for (const method of ["order", "range", "ilike", "gte", "lt", "lte", "gt", "eq", "in", "or", "is"]) {
        chain[method] = (...args: unknown[]) => {
          entry.calls.push([method, args]);
          return chain;
        };
      }
      return chain;
    },
  }),
}));

const { listSignups } = await import("@/lib/admin/people/queries");
const { PAGE_SIZE, SIGNUP_COLUMNS } = await import("@/lib/admin/people/signups");
const { QA_EXCLUSION_GROUPS } = await import("@/lib/admin/people/exclude-qa");

const profilesMain = () => recorded.find((e) => e.table === "profiles")!;
const memberReads = () => recorded.filter((e) => e.table === "organization_members");
const callArgs = (entry: Recorded, method: string) => entry.calls.filter(([m]) => m === method).map(([, a]) => a);
const rowOf = (id: string) => ({ id, email: `address-text-${id}`, created_at: "t", referred_by: null });

beforeEach(() => {
  recorded.length = 0;
  mainRows = [];
  mainCount = 0;
  referrerRows = [];
  memberRows = [];
  memberError = null;
});

describe("which select string each filter uses", () => {
  it("All: the whitelist, exactly as it was (no embed, no filter on the membership)", async () => {
    mainRows = [rowOf("a")];
    mainCount = 1;
    await listSignups({ page: 1 });
    expect(profilesMain().select?.[0]).toBe(SIGNUP_COLUMNS);
    expect(callArgs(profilesMain(), "is")).toHaveLength(0);
  });

  it("Employers: the whitelist plus an INNER embed of the membership table, no `is` filter", async () => {
    mainRows = [rowOf("a")];
    mainCount = 1;
    await listSignups({ page: 1, role: "employers" });
    expect(profilesMain().select?.[0]).toBe(`${SIGNUP_COLUMNS}, organization_members!inner(user_id)`);
    expect(callArgs(profilesMain(), "is")).toHaveLength(0);
    expect(profilesMain().select?.[1]).toEqual({ count: "exact" });
  });

  it("Seekers: the whitelist plus a LEFT embed, filtered to people whose embed is empty", async () => {
    mainRows = [rowOf("a")];
    mainCount = 1;
    await listSignups({ page: 1, role: "seekers" });
    expect(profilesMain().select?.[0]).toBe(`${SIGNUP_COLUMNS}, organization_members!left(user_id)`);
    expect(callArgs(profilesMain(), "is")).toEqual([["organization_members", null]]);
    expect(profilesMain().select?.[1]).toEqual({ count: "exact" });
  });

  it("the whitelist itself is never edited by a filter: the profile columns requested are the same under all three", async () => {
    for (const role of [undefined, "employers", "seekers"] as const) {
      recorded.length = 0;
      mainRows = [rowOf("a")];
      await listSignups({ page: 1, role });
      expect(profilesMain().select?.[0]).toContain(SIGNUP_COLUMNS);
    }
  });
});

describe("the filters compose with each other, with paging, and with the QA exclusion, on ONE query", () => {
  it("Seekers + email + both dates + page 2 land on the same builder, with the page-2 range and the paged order", async () => {
    mainRows = [rowOf("a")];
    mainCount = 120;
    await listSignups({ page: 2, role: "seekers", email: "ada", from: "2026-09-01", to: "2026-09-07" });
    const names = profilesMain().calls.map(([m]) => m);
    expect(names).toEqual(expect.arrayContaining(["order", "range", "ilike", "gte", "lt", "is", "or"]));
    expect(callArgs(profilesMain(), "range")[0]).toEqual([PAGE_SIZE, PAGE_SIZE * 2 - 1]);
    expect(callArgs(profilesMain(), "ilike")[0]).toEqual(["email", "%ada%"]);
    expect(callArgs(profilesMain(), "order")[0]).toEqual(["created_at", { ascending: false }]);
  });

  it("every QA exclusion group is applied under every filter, on the query that is counted and paged", async () => {
    for (const role of [undefined, "employers", "seekers"] as const) {
      recorded.length = 0;
      mainRows = [rowOf("a")];
      await listSignups({ page: 1, role });
      expect(callArgs(profilesMain(), "or"), `role=${String(role)}`).toEqual(QA_EXCLUSION_GROUPS.map((g) => [g]));
    }
  });

  it("the page count comes from the FILTERED total", async () => {
    mainRows = [rowOf("a")];
    mainCount = 101;
    const result = await listSignups({ page: 1, role: "employers" });
    expect(result.total).toBe(101);
    expect(result.pageCount).toBe(3);
  });
});

describe("the label: ONE extra read of the membership table, for the people on this page", () => {
  it("reads user ids only, by .in() on exactly the ids on the page, once", async () => {
    mainRows = [rowOf("a"), rowOf("b"), rowOf("c")];
    mainCount = 3;
    memberRows = [{ user_id: "b" }];
    await listSignups({ page: 1 });
    expect(memberReads()).toHaveLength(1);
    expect(memberReads()[0].select?.[0]).toBe("user_id");
    expect(callArgs(memberReads()[0], "in")).toEqual([["user_id", ["a", "b", "c"]]]);
  });

  it("is bounded by the page: never more ids than PAGE_SIZE", async () => {
    mainRows = Array.from({ length: PAGE_SIZE }, (_, i) => rowOf(`id-${i}`));
    mainCount = 400;
    await listSignups({ page: 3 });
    const ids = callArgs(memberReads()[0], "in")[0][1] as string[];
    expect(ids).toHaveLength(PAGE_SIZE);
    expect(new Set(ids).size).toBe(PAGE_SIZE);
  });

  it("is not made when the page is empty", async () => {
    await listSignups({ page: 1, role: "seekers" });
    expect(memberReads()).toHaveLength(0);
  });

  it("labels Employer for an id with a membership row and Seeker for one without, whichever filter is on", async () => {
    mainRows = [rowOf("a"), rowOf("b"), rowOf("c")];
    mainCount = 3;
    memberRows = [{ user_id: "a" }, { user_id: "a" }, { user_id: "c" }]; // 'a' belongs to two organisations
    for (const role of [undefined, "employers", "seekers"] as const) {
      const result = await listSignups({ page: 1, role });
      expect(result.rows.map((r) => [r.id, r.role]), `role=${String(role)}`).toEqual([
        ["a", "employer"],
        ["b", "seeker"],
        ["c", "employer"],
      ]);
    }
  });

  it("keeps every existing field of every row exactly as it was", async () => {
    mainRows = [{ id: "a", email: "address-text-a", first_name: "Ada", last_name: "Okafor", country: "NG", created_at: "2026-09-01T10:00:00.000Z", credits_balance: 12, market_segment: "local", referred_by: null }];
    mainCount = 1;
    const { rows } = await listSignups({ page: 1 });
    expect(rows[0]).toEqual({
      id: "a",
      email: "address-text-a",
      name: "Ada Okafor",
      country: "NG",
      createdAt: "2026-09-01T10:00:00.000Z",
      creditsBalance: 12,
      marketSegment: "local",
      referredBy: null,
      referredByEmail: null,
      role: "seeker",
    });
  });

  it("does not guess when the read fails: the page fails rather than calling everyone a Seeker", async () => {
    mainRows = [rowOf("a")];
    mainCount = 1;
    memberError = { message: "boom" };
    await expect(listSignups({ page: 1 })).rejects.toMatchObject({ message: "boom" });
  });

  it("still resolves referrer emails first, then reads memberships (the existing order of the first two queries is kept)", async () => {
    mainRows = [{ id: "a", email: "address-text-a", created_at: "t", referred_by: "ref-1" }];
    mainCount = 1;
    referrerRows = [{ id: "ref-1", email: "referrer-text" }];
    await listSignups({ page: 1 });
    expect(recorded.map((e) => e.table)).toEqual(["profiles", "profiles", "organization_members"]);
  });
});
