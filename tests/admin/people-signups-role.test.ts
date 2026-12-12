/**
 * /admin/people/signups: the Role column and the Role filter, against the real database (ADMIN-SIGNUPS-ROLE-1).
 *
 * THE RULE. There is no role column on a person. An EMPLOYER is someone with at least one organization_members row (any role inside the organisation); a SEEKER is everyone else. They are exact complements, so
 * a person who has an organisation they never joined (or who left it) is a Seeker. The page's Seekers filter is a LEFT embed that must be empty (PostgREST: `organization_members!left(user_id)` with
 * `organization_members=is.null`); the Employers filter is an INNER embed; the label is one read of organization_members for the ids on the page. The same rule is what migration 0285 gives the admin messaging
 * audiences, so the last describe runs the REAL resolver (the admin messaging segment resolver) on the same people and requires the same answer, the way people-signups-qa-filter.test.ts does for the QA rule.
 *
 * ONE dataset, used by every test, built from UNPOOLED auth users (nothing leased from the shared test pool: this file needs 106 and the pool holds 40). Their profiles carry created_at values in the year 2029, on
 * two days, so the date filter scopes every read to exactly these rows and nothing another file creates can appear. THE YEAR IS IN THE PAST OF 2031 ON PURPOSE: people-signups-qa-filter.test.ts counts every
 * profile created after 2031-02-28 across the whole database, so a fixture dated later than that would change its answer whenever the two files run in the same suite. There are MORE than one page of each role (53 seekers and 51 employers), so "page 2 of a filtered
 * set" is a real second page and not an empty one; QA accounts of both roles sit in the same window, so a filter that forgot the QA exclusion cannot pass.
 *
 *   51 employers    e0..e50   all in organisation A (e0 owner); e0 is ALSO in organisation B, so one person with two memberships must appear once
 *   51 seekers      s0..s50   no membership
 *    1 creator      c         created organisation D and never joined it            -> Seeker ("an employer with no organisation")
 *    1 former       f         joined organisation A, then the membership was removed -> Seeker
 *    1 QA employer  qe        first name QA, member of organisation C                -> in no list, no total
 *    1 QA seeker    qs        first name QA                                          -> in no list, no total
 *
 * NO EMAIL-STYLE STRING is written in this file: addresses are built from the support module's test-account domain constant, and everything else is a plain word.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin, deleteTestUsers } from "../support/auth";
import { TEST_ACCOUNT_DOMAIN } from "../support/fixture-accounts";
import { deleteOrgsCascade } from "../support/delete-orgs";
import { haveLocalDb, runSql } from "../support/local-psql";
import { isQaAccount } from "@/lib/profile/qa-account";
import { NOTIFICATION_RPCS } from "@/lib/notifications/contract-db";
import { listSignups } from "@/lib/admin/people/queries";
import { PAGE_SIZE, type SignupListSpec } from "@/lib/admin/people/signups";

const T = randomUUID().slice(0, 8);
const DAY1 = "2029-06-10";
const DAY2 = "2029-06-11";
const WINDOW = { from: DAY1, to: DAY2 } as const;
const BASE1 = Date.parse(`${DAY1}T00:00:00.000Z`);
const BASE2 = Date.parse(`${DAY2}T00:00:00.000Z`);
const CONCURRENCY = 5;

type Kind = "employer" | "seeker" | "creator" | "former" | "qa-employer" | "qa-seeker";

interface Row {
  tag: string;
  kind: Kind;
  id: string;
  email: string;
  createdAt: string;
  /** Holds a membership (what makes an Employer). The former member does not: the row was removed. */
  member: boolean;
  qa: boolean;
}

const rows: Row[] = [];
const createdIds: string[] = [];
const orgIds: string[] = [];
const operatorIds: string[] = [];
const roleIds: string[] = [];

const authEmail = (tag: string) => `rf${T}-${tag}${TEST_ACCOUNT_DOMAIN}`;

async function mapLimit<X, R>(items: readonly X[], limit: number, fn: (item: X, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await fn(items[i], i);
  });
  await Promise.all(workers);
  return results;
}

/** An unpooled auth user, retried a few times ONLY when the auth API reports a rate limit. */
async function createUnpooledUser(email: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (!error && data.user) {
      createdIds.push(data.user.id);
      return data.user.id;
    }
    if (attempt < 4 && error && /rate limit/i.test(error.message)) {
      await new Promise((r) => setTimeout(r, 500 * attempt));
      continue;
    }
    throw new Error(`createUser ${email}: ${error?.message ?? "no user returned"}`);
  }
}

async function makeOrg(tag: string, createdBy: string): Promise<string> {
  const { data, error } = await admin.from("organizations").insert({ name: `rf-org-${tag}-${T}`, domain: `rf-${T}-${tag}.example.test`, created_by: createdBy }).select("id").single();
  if (error || !data) throw new Error(`org ${tag}: ${error?.message ?? "no org"}`);
  orgIds.push(data.id);
  return data.id;
}

async function makeOperator(): Promise<string> {
  const { data: role, error: re } = await admin.from("admin_roles").insert({ name: `rf role ${T}` }).select("id").single();
  if (re || !role) throw new Error(`role: ${re?.message}`);
  roleIds.push(role.id);
  const { error: pe } = await admin.from("admin_role_permissions").insert({ role_id: role.id, permission: "user_messaging" as never });
  if (pe) throw new Error(`permission: ${pe.message}`);
  const email = authEmail("op");
  const id = await createUnpooledUser(email);
  operatorIds.push(id);
  const { error: oe } = await admin.from("admin_users").insert({ id, email, role_id: role.id });
  if (oe) throw new Error(`operator: ${oe.message}`);
  return id;
}

beforeAll(async () => {
  const plan: Array<{ tag: string; kind: Kind }> = [
    ...Array.from({ length: 51 }, (_, i) => ({ tag: `e${i}`, kind: "employer" as const })),
    ...Array.from({ length: 51 }, (_, i) => ({ tag: `s${i}`, kind: "seeker" as const })),
    { tag: "c", kind: "creator" },
    { tag: "f", kind: "former" },
    { tag: "qe", kind: "qa-employer" },
    { tag: "qs", kind: "qa-seeker" },
  ];
  // A fixed shuffle (the same every run) so the roles are interleaved through both days instead of sitting in blocks.
  const order = plan.map((p, i) => ({ p, k: (i * 37) % plan.length })).sort((a, b) => a.k - b.k);
  const SPLIT = Math.floor(plan.length / 2);

  const built = await mapLimit(order, CONCURRENCY, async ({ p }, i) => {
    const email = authEmail(p.tag);
    const id = await createUnpooledUser(email);
    const createdAt = new Date(i < SPLIT ? BASE1 + i * 60_000 : BASE2 + (i - SPLIT) * 60_000).toISOString();
    const qa = p.kind === "qa-employer" || p.kind === "qa-seeker";
    const first = qa ? "QA" : `Rf${T}${p.tag}`;
    const last = p.kind === "qa-employer" ? "Employer" : p.kind === "qa-seeker" ? "Seeker" : "Fixture";
    const { error } = await admin.from("profiles").update({ first_name: first, last_name: last, created_at: createdAt }).eq("id", id);
    if (error) throw new Error(`profile ${p.tag}: ${error.message}`);
    return { tag: p.tag, kind: p.kind, id, email, createdAt, member: p.kind === "employer" || p.kind === "qa-employer", qa } satisfies Row;
  });
  rows.push(...built);

  const by = (tag: string) => rows.find((r) => r.tag === tag)!;
  const orgA = await makeOrg("a", by("e0").id);
  const orgB = await makeOrg("b", by("e0").id);
  const orgC = await makeOrg("c", by("qe").id);
  await makeOrg("d", by("c").id); // an organisation nobody joined: its creator has no membership

  type MemberRow = { organization_id: string; user_id: string; role: "owner" | "admin" };
  const memberships: MemberRow[] = [
    ...rows.filter((r) => r.kind === "employer").map((r): MemberRow => ({ organization_id: orgA, user_id: r.id, role: r.tag === "e0" ? "owner" : "admin" })),
    { organization_id: orgB, user_id: by("e0").id, role: "owner" },
    { organization_id: orgC, user_id: by("qe").id, role: "owner" },
    { organization_id: orgA, user_id: by("f").id, role: "admin" },
  ];
  const { error: me } = await admin.from("organization_members").insert(memberships);
  if (me) throw new Error(`memberships: ${me.message}`);
  // the former member leaves: no membership row remains
  const { error: de } = await admin.from("organization_members").delete().eq("user_id", by("f").id);
  if (de) throw new Error(`former member: ${de.message}`);
}, 300_000);

afterAll(async () => {
  const problems: string[] = [];
  const check = async (what: string, run: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await run;
    if (error) problems.push(`${what}: ${error.message}`);
  };
  await check("operators", admin.from("admin_users").delete().in("id", operatorIds));
  await check("roles", admin.from("admin_roles").delete().in("id", roleIds));
  await deleteOrgsCascade(admin, orgIds);
  await deleteTestUsers(createdIds);
  if (problems.length) throw new Error(`teardown: ${problems.join("; ")}`);
}, 300_000);

/* ── what the answer should be, worked out from the fixture and never from the code under test ── */

type Filter = Partial<Pick<SignupListSpec, "role" | "email" | "from" | "to">>;
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00.000Z`) + 86_400_000).toISOString();

function expectedRows(f: Filter): Row[] {
  return rows
    .filter((r) => !r.qa)
    .filter((r) => f.role === undefined || (f.role === "employers" ? r.member : !r.member))
    .filter((r) => !f.email || r.email.toLowerCase().includes(f.email))
    .filter((r) => !f.from || r.createdAt >= `${f.from}T00:00:00.000Z`)
    .filter((r) => !f.to || r.createdAt < nextDay(f.to))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function whole(f: Filter) {
  const first = await listSignups({ page: 1, ...f });
  const pages = [first];
  for (let p = 2; p <= first.pageCount; p++) pages.push(await listSignups({ page: p, ...f }));
  return { total: first.total, pageCount: first.pageCount, pages, rows: pages.flatMap((p) => p.rows) };
}

const ids = (list: ReadonlyArray<{ id: string }>) => list.map((r) => r.id);
const byTag = (tag: string) => rows.find((r) => r.tag === tag)!;
const SEEKER_COUNT = 53; // 51 plain + creator + former
const EMPLOYER_COUNT = 51;

describe("the dataset is what the tests think it is", () => {
  it("has more than one page of each role, QA accounts of both roles, and the odd cases", () => {
    expect(expectedRows({ ...WINDOW, role: "seekers" })).toHaveLength(SEEKER_COUNT);
    expect(expectedRows({ ...WINDOW, role: "employers" })).toHaveLength(EMPLOYER_COUNT);
    expect(SEEKER_COUNT, "a second page of Seekers must exist or page 2 proves nothing").toBeGreaterThan(PAGE_SIZE);
    expect(EMPLOYER_COUNT, "a second page of Employers must exist or page 2 proves nothing").toBeGreaterThan(PAGE_SIZE);
    expect(rows.filter((r) => r.qa)).toHaveLength(2);
    expect(rows.map((r) => r.id)).toHaveLength(106);
  });

  it("the QA accounts are QA by the repo's own rule, and the real ones are not", async () => {
    const { data, error } = await admin.from("profiles").select("id, email, first_name, last_name, referral_leaderboard_display_name").in("id", ids(rows));
    expect(error).toBeNull();
    for (const p of data ?? []) {
      const row = rows.find((r) => r.id === p.id)!;
      const qa = isQaAccount({ email: p.email, firstName: p.first_name, lastName: p.last_name, leaderboardName: p.referral_leaderboard_display_name });
      expect(qa, row.tag).toBe(row.qa);
      expect(p.email.toLowerCase(), `the profile email of ${row.tag} is the auth email`).toBe(row.email.toLowerCase());
    }
  });

  it("the memberships are what the plan says: the former member has none; e0 has two; the creator has none", async () => {
    const { data, error } = await admin.from("organization_members").select("user_id").in("user_id", ids(rows));
    expect(error).toBeNull();
    const counts = new Map<string, number>();
    for (const m of data ?? []) counts.set(m.user_id, (counts.get(m.user_id) ?? 0) + 1);
    expect(counts.get(byTag("e0").id)).toBe(2);
    expect(counts.get(byTag("e1").id)).toBe(1);
    expect(counts.get(byTag("f").id)).toBeUndefined();
    expect(counts.get(byTag("c").id)).toBeUndefined();
    expect(counts.get(byTag("s0").id)).toBeUndefined();
    expect(counts.get(byTag("qe").id)).toBe(1);
  });
});

describe("the label", () => {
  it("every listed person is labelled Employer if they hold a membership and Seeker if they do not", async () => {
    const list = await whole(WINDOW);
    expect(list.rows).toHaveLength(SEEKER_COUNT + EMPLOYER_COUNT);
    const wrong = list.rows.filter((r) => r.role !== (rows.find((x) => x.id === r.id)!.member ? "employer" : "seeker"));
    expect(wrong.map((r) => r.id)).toEqual([]);
    expect(list.rows.filter((r) => r.role === "employer")).toHaveLength(EMPLOYER_COUNT);
    expect(list.rows.filter((r) => r.role === "seeker")).toHaveLength(SEEKER_COUNT);
  });

  it("an employer with no organisation shows Seeker: someone who created an organisation and never joined it, and someone who left theirs", async () => {
    const list = await whole(WINDOW);
    for (const tag of ["c", "f"]) {
      const row = list.rows.find((r) => r.id === byTag(tag).id);
      expect(row, `${tag} is listed`).toBeDefined();
      expect(row!.role, tag).toBe("seeker");
    }
    expect(ids((await whole({ ...WINDOW, role: "employers" })).rows)).not.toContain(byTag("c").id);
    expect(ids((await whole({ ...WINDOW, role: "employers" })).rows)).not.toContain(byTag("f").id);
    expect(ids((await whole({ ...WINDOW, role: "seekers" })).rows)).toEqual(expect.arrayContaining([byTag("c").id, byTag("f").id]));
  });

  it("a person in two organisations is one Employer row, in every view", async () => {
    for (const role of [undefined, "employers"] as const) {
      const list = await whole({ ...WINDOW, role });
      const hits = list.rows.filter((r) => r.id === byTag("e0").id);
      expect(hits, `role=${String(role)}`).toHaveLength(1);
      expect(hits[0].role).toBe("employer");
    }
  });

  it("every existing field of a row is unchanged, and the row gained exactly one: role", async () => {
    const row = (await listSignups({ page: 1, ...WINDOW })).rows[0];
    expect(Object.keys(row).sort()).toEqual(
      ["country", "createdAt", "creditsBalance", "email", "id", "marketSegment", "name", "referredBy", "referredByEmail", "role"].sort(),
    );
    expect(row.name).toMatch(new RegExp(`^Rf${T}`));
  });
});

describe("the Role filter", () => {
  it("Seekers returns exactly the people with no membership, newest first, with the right total and page count", async () => {
    const want = expectedRows({ ...WINDOW, role: "seekers" });
    const got = await whole({ ...WINDOW, role: "seekers" });
    expect(ids(got.rows)).toEqual(ids(want));
    expect(got.total).toBe(SEEKER_COUNT);
    expect(got.pageCount).toBe(2);
    expect(got.rows.every((r) => r.role === "seeker")).toBe(true);
    const times = got.rows.map((r) => r.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("Employers returns exactly the people with at least one membership, each once", async () => {
    const want = expectedRows({ ...WINDOW, role: "employers" });
    const got = await whole({ ...WINDOW, role: "employers" });
    expect(ids(got.rows)).toEqual(ids(want));
    expect(new Set(ids(got.rows)).size).toBe(got.rows.length);
    expect(got.total).toBe(EMPLOYER_COUNT);
    expect(got.pageCount).toBe(2);
    expect(got.rows.every((r) => r.role === "employer")).toBe(true);
  });

  it("All equals the unfiltered list, row for row", async () => {
    const unfiltered = await whole(WINDOW);
    const all = await whole({ ...WINDOW, role: undefined });
    expect(all.rows).toEqual(unfiltered.rows);
    expect(all.total).toBe(unfiltered.total);
    expect(ids(unfiltered.rows)).toEqual(ids(expectedRows(WINDOW)));
    expect(unfiltered.total).toBe(SEEKER_COUNT + EMPLOYER_COUNT);
  });

  it("Seekers and Employers are exact complements: disjoint, together all of All, and their totals add up", async () => {
    const [s, e, a] = [await whole({ ...WINDOW, role: "seekers" }), await whole({ ...WINDOW, role: "employers" }), await whole(WINDOW)];
    expect(ids(s.rows).filter((id) => ids(e.rows).includes(id))).toEqual([]);
    expect([...ids(s.rows), ...ids(e.rows)].sort()).toEqual(ids(a.rows).sort());
    expect(s.total + e.total).toBe(a.total);
  });
});

describe("the filters combine, with each other and with paging", () => {
  const cases: Array<[string, Filter]> = [
    ["Seekers + the seekers' email term", { ...WINDOW, role: "seekers", email: `rf${T}-s` }],
    ["Seekers + an email term that only employers match (nothing)", { ...WINDOW, role: "seekers", email: `rf${T}-e` }],
    ["Employers + the employers' email term", { ...WINDOW, role: "employers", email: `rf${T}-e` }],
    ["Employers + a narrower email term", { ...WINDOW, role: "employers", email: `rf${T}-e1` }],
    ["Seekers + the second day only", { role: "seekers", from: DAY2, to: DAY2 }],
    ["Employers + the first day only", { role: "employers", from: DAY1, to: DAY1 }],
    ["Employers + email + one day", { role: "employers", email: `rf${T}-e`, from: DAY2, to: DAY2 }],
    ["Seekers + email + both days", { role: "seekers", email: `rf${T}-s`, ...WINDOW }],
  ];

  it.each(cases)("%s: exactly the expected people, in order, with the right total", async (_label, f) => {
    const want = expectedRows(f);
    const got = await whole(f);
    expect(ids(got.rows)).toEqual(ids(want));
    expect(got.total).toBe(want.length);
    expect(got.pageCount).toBe(Math.max(1, Math.ceil(want.length / PAGE_SIZE)));
  });

  it("page 2 of Seekers is the next people, with no holes where QA accounts or members were", async () => {
    const want = expectedRows({ ...WINDOW, role: "seekers" });
    const p1 = await listSignups({ page: 1, ...WINDOW, role: "seekers" });
    const p2 = await listSignups({ page: 2, ...WINDOW, role: "seekers" });
    expect(p1.rows).toHaveLength(PAGE_SIZE);
    expect(ids(p1.rows)).toEqual(ids(want.slice(0, PAGE_SIZE)));
    expect(ids(p2.rows)).toEqual(ids(want.slice(PAGE_SIZE)));
    expect(p2.rows).toHaveLength(SEEKER_COUNT - PAGE_SIZE);
  });

  it("page 2 of Employers is the one remaining person", async () => {
    const want = expectedRows({ ...WINDOW, role: "employers" });
    const p1 = await listSignups({ page: 1, ...WINDOW, role: "employers" });
    const p2 = await listSignups({ page: 2, ...WINDOW, role: "employers" });
    expect(p1.rows).toHaveLength(PAGE_SIZE);
    expect(ids(p2.rows)).toEqual(ids(want.slice(PAGE_SIZE)));
    expect(p2.rows).toHaveLength(EMPLOYER_COUNT - PAGE_SIZE);
  });

  it("page 2 of a doubly filtered set (role + email) is also a real second page", async () => {
    const f: Filter = { ...WINDOW, role: "seekers", email: `rf${T}-s` };
    const want = expectedRows(f);
    expect(want.length).toBeGreaterThan(PAGE_SIZE);
    const p2 = await listSignups({ page: 2, ...f });
    expect(ids(p2.rows)).toEqual(ids(want.slice(PAGE_SIZE)));
    expect(p2.total).toBe(want.length);
  });
});

describe("QA and test accounts stay out under every filter", () => {
  it.each([undefined, "seekers", "employers"] as const)("role=%s: neither QA account is listed, and the total does not count them", async (role) => {
    const got = await whole({ ...WINDOW, role });
    expect(ids(got.rows)).not.toContain(byTag("qe").id);
    expect(ids(got.rows)).not.toContain(byTag("qs").id);
    expect(got.total).toBe(expectedRows({ ...WINDOW, role }).length);
  });

  it("the QA employer is a member, and still appears in no Employers page; the QA seeker in no Seekers page", async () => {
    expect(byTag("qe").member).toBe(true);
    expect(ids((await whole({ ...WINDOW, role: "employers" })).rows)).not.toContain(byTag("qe").id);
    expect(ids((await whole({ ...WINDOW, role: "seekers" })).rows)).not.toContain(byTag("qs").id);
  });
});

describe("this page's definition and the 0285 segment rule give the same answer for the same people (the real resolver)", () => {
  let operator = "";
  const resolved: Record<"seekers" | "employers" | "everyone", Set<string>> = { seekers: new Set(), employers: new Set(), everyone: new Set() };
  let ran = false;

  beforeAll(async () => {
    if (!haveLocalDb()) return;
    operator = await makeOperator();
    const list = rows.map((r) => `'${r.id}'`).join(", ");
    const call = (key: string) => `select '${key}' as k, x.id::text from public.${NOTIFICATION_RPCS.resolveAdminSegment}('${key}', '{}'::jsonb, '${operator}'::uuid) as x(id) where x.id in (${list})`;
    const out = runSql([call("seekers"), call("employers"), call("everyone")].join(" union all ") + ";");
    if (!out.ok) throw new Error(`resolver: ${out.stderr}`);
    for (const line of out.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const [key, id] = line.split("|");
      resolved[key as keyof typeof resolved].add(id);
    }
    ran = true;
  }, 120_000);

  it.skipIf(!haveLocalDb())("the resolver ran, and found fixture people under every key", () => {
    expect(ran).toBe(true);
    expect(resolved.seekers.size).toBeGreaterThan(0);
    expect(resolved.employers.size).toBeGreaterThan(0);
  });

  it.skipIf(!haveLocalDb())("'seekers' (0285) is exactly the page's Seekers filter over these people", async () => {
    expect([...resolved.seekers].sort()).toEqual(ids((await whole({ ...WINDOW, role: "seekers" })).rows).sort());
  });

  it.skipIf(!haveLocalDb())("'employers' (0285) is exactly the page's Employers filter over these people", async () => {
    expect([...resolved.employers].sort()).toEqual(ids((await whole({ ...WINDOW, role: "employers" })).rows).sort());
  });

  it.skipIf(!haveLocalDb())("'everyone' (0285) is exactly the page with no role filter, and every label agrees with the segment the person is in", async () => {
    const list = await whole(WINDOW);
    expect([...resolved.everyone].sort()).toEqual(ids(list.rows).sort());
    for (const r of list.rows) expect(r.role === "employer", r.id).toBe(resolved.employers.has(r.id));
  });
});
