import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Signups PAGE with its Role column and Role filter (ADMIN-SIGNUPS-ROLE-1), rendered to static markup with the list query stood in (the page needs an admin session to render for real; the query itself is
 * people-signups-role.test.ts's job, against the real database).
 *
 * Pinned here: the columns and their order (the seven that existed, in the order they had, with Role added), the control and where it sits, that every paging link keeps the role, and the audit row the page writes.
 * NO EMAIL-STYLE STRING appears: fixtures are plain words.
 */
const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  total: 0,
  specs: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/admin/require-admin", () => ({ requirePermission: async () => ({ adminId: "admin-1", email: "operator", displayName: "Operator", sessionId: "s-1", permissions: ["people_list"] }) }));
vi.mock("@/lib/admin/audit", () => ({ recordAdminAction: async (input: Record<string, unknown>) => void state.audits.push(input) }));
vi.mock("@/lib/admin/people/queries", () => ({
  listSignups: async (spec: Record<string, unknown>) => {
    state.specs.push(spec);
    return { rows: state.rows, total: state.total, page: (spec.page as number) ?? 1, pageCount: Math.max(1, Math.ceil(state.total / 50)) };
  },
}));
vi.mock("@/lib/admin/people/actions", () => ({ countNewSignupsAction: async () => 0 }));

const page = await import("@/app/admin/(protected)/people/signups/page");

const row = (id: string, role: "seeker" | "employer", over: Record<string, unknown> = {}) => ({
  id,
  email: `address-text-${id}`,
  name: `Person ${id}`,
  country: "Nigeria",
  createdAt: "2026-09-01T10:00:00.000Z",
  creditsBalance: 7,
  marketSegment: "local",
  referredBy: null,
  referredByEmail: null,
  role,
  ...over,
});

async function render(params: Record<string, string> = {}) {
  return renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(params) }));
}
const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();
const headers = (html: string) => [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
const rowsOf = (html: string) =>
  [...html.matchAll(/<tr[^>]*data-testid="signup-row"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1])));
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

beforeEach(() => {
  state.rows = [row("a", "employer"), row("b", "seeker")];
  state.total = 2;
  state.specs = [];
  state.audits = [];
});

describe("the columns", () => {
  it("the seven that existed keep their order; Role is the one new column, right after Segment", async () => {
    const h = headers(await render());
    expect(h).toEqual(["Name", "Email", "Country", "Signed up", "Credits", "Segment", "Role", "Referred by"]);
    expect(h.filter((c) => c !== "Role")).toEqual(["Name", "Email", "Country", "Signed up", "Credits", "Segment", "Referred by"]);
  });

  it("shows Employer for an employer and Seeker for a seeker, in the Role column", async () => {
    const cells = rowsOf(await render());
    expect(cells).toHaveLength(2);
    expect(cells[0][6]).toBe("Employer");
    expect(cells[1][6]).toBe("Seeker");
  });

  it("every other cell of a row is what it was: name, email, country, credits, segment, referrer", async () => {
    state.rows = [row("a", "employer", { referredBy: "ref-1", referredByEmail: "referrer-text" })];
    const [cells] = rowsOf(await render());
    expect(cells[0]).toBe("Person a");
    expect(cells[1]).toBe("address-text-a");
    expect(cells[2]).toBe("Nigeria");
    expect(cells[4]).toBe("7");
    expect(cells[5]).toBe("local");
    expect(cells[7]).toBe("referrer-text");
  });
});

describe("the Role filter control", () => {
  it("is a select named role with All, Seekers and Employers, labelled Role, and All is selected by default", async () => {
    const html = await render();
    expect(html).toMatch(/<label[^>]*for="signup-role"[^>]*>Role<\/label>/);
    expect(html).toMatch(/<select[^>]*name="role"/);
    const options = [...html.matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)<\/option>/g)].filter((m) => m[1] !== "");
    expect(options.map((m) => [m[1], m[3]])).toEqual([
      ["all", "All"],
      ["seekers", "Seekers"],
      ["employers", "Employers"],
    ]);
    expect(options.filter((m) => /selected/.test(m[2])).map((m) => m[1])).toEqual(["all"]);
  });

  it("shows the chosen role as selected, and hands the page's spec the role", async () => {
    for (const role of ["seekers", "employers"]) {
      state.specs = [];
      const html = await render({ role });
      const selected = [...html.matchAll(/<option value="([^"]*)"([^>]*)>/g)].filter((m) => /selected/.test(m[2])).map((m) => m[1]);
      expect(selected, `role=${role}`).toEqual([role]);
      expect(state.specs[0].role).toBe(role);
    }
  });

  it("sits beside the email, from and to filters, inside the same form, before the Filter button", async () => {
    const form = (await render()).match(/<form[\s\S]*?<\/form>/)![0];
    const at = (needle: string) => form.indexOf(needle);
    expect(at('name="email"')).toBeGreaterThan(-1);
    expect(at('name="email"')).toBeLessThan(at('name="from"'));
    expect(at('name="from"')).toBeLessThan(at('name="to"'));
    expect(at('name="to"')).toBeLessThan(at('name="role"'));
    expect(at('name="role"')).toBeLessThan(at(">Filter<"));
    expect(form).toContain('method="get"');
  });

  it("leaves the three existing controls as they were", async () => {
    const form = (await render()).match(/<form[\s\S]*?<\/form>/)![0];
    expect(form).toMatch(/<input[^>]*name="email"[^>]*type="search"|<input[^>]*type="search"[^>]*name="email"/);
    expect(form).toMatch(/<input[^>]*name="from"[^>]*type="date"|<input[^>]*type="date"[^>]*name="from"/);
    expect(form).toMatch(/<input[^>]*name="to"[^>]*type="date"|<input[^>]*type="date"[^>]*name="to"/);
    expect(form).toContain("Email contains");
  });

  it("offers Clear when only the role is set, and not when nothing is", async () => {
    expect(hrefs(await render({ role: "employers" }))).toContain("/admin/people/signups");
    expect(text(await render({ role: "employers" }))).toContain("Clear");
    expect(text(await render())).not.toContain("Clear");
  });
});

describe("paging keeps the role", () => {
  it("the Newer and Older links carry role (and the other filters) and only the page changes", async () => {
    state.total = 120; // three pages
    const links = hrefs(await render({ role: "employers", email: "ada", page: "2" })).filter((h) => h.startsWith("/admin/people/signups?"));
    expect(links).toContain("/admin/people/signups?email=ada&role=employers");
    expect(links).toContain("/admin/people/signups?email=ada&role=employers&page=3");
  });

  it("with no role the links are exactly what they were", async () => {
    state.total = 120;
    const links = hrefs(await render({ page: "2" })).filter((h) => h.startsWith("/admin/people/signups?") || h === "/admin/people/signups");
    expect(links).toContain("/admin/people/signups");
    expect(links).toContain("/admin/people/signups?page=3");
    expect(links.join(" ")).not.toContain("role=");
  });
});

describe("the audit row", () => {
  it("is still one people.listed row per render, on profiles, with every existing key and value, plus role_filter", async () => {
    state.total = 7;
    await render({ page: "1", email: "ada", from: "2026-09-01", to: "2026-09-07", role: "seekers" });
    expect(state.audits).toHaveLength(1);
    const audit = state.audits[0];
    expect(audit.action).toBe("people.listed");
    expect(audit.targetTable).toBe("profiles");
    expect(audit.detail).toEqual({
      page: 1,
      page_size: 50,
      email_filter: "ada",
      from: "2026-09-01",
      to: "2026-09-07",
      returned: 2,
      total: 7,
      role_filter: "seekers",
    });
    expect(Object.keys(audit.detail as object).sort()).toEqual(["email_filter", "from", "page", "page_size", "returned", "role_filter", "to", "total"]);
  });

  it("with no filters: the old values (nulls) and role_filter 'all'", async () => {
    await render();
    expect(state.audits[0].detail).toEqual({ page: 1, page_size: 50, email_filter: null, from: null, to: null, returned: 2, total: 2, role_filter: "all" });
  });

  it("an unrecognised role in the address bar is logged as 'all', never as what was typed", async () => {
    await render({ role: "someone-typed-this" });
    expect((state.audits[0].detail as Record<string, unknown>).role_filter).toBe("all");
    expect(JSON.stringify(state.audits[0])).not.toContain("someone-typed-this");
  });
});
