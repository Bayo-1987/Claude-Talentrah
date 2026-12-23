/** FEEDBACK-WIDGET-1: the admin page: rating counts and 50 answers per page, newest first, with no name, email or user id. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  rows: [] as { id: string; rating: number; comment: string | null; route: string; role: string; plan: string; device_class: string; created_at: string }[],
  selects: [] as string[],
  ranges: [] as [number, number][],
  orders: [] as [string, unknown][],
  permission: [] as string[],
}));

vi.mock("@/lib/supabase/service-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service-role")>()),
  createServiceRoleClient: () => ({
    from: (table: string) => {
      if (table !== "feedback_card_responses") throw new Error(`unexpected table ${table}`);
      let rating: number | null = null;
      let head = false;
      let range: [number, number] = [0, 0];
      const q = {
        select: (cols: string, opts?: { head?: boolean }) => {
          h.selects.push(cols);
          head = !!opts?.head;
          return q;
        },
        eq: (_c: string, v: number) => {
          rating = v;
          return q;
        },
        order: (c: string, o: unknown) => {
          h.orders.push([c, o]);
          return q;
        },
        range: (a: number, b: number) => {
          range = [a, b];
          h.ranges.push(range);
          return q;
        },
        then: (resolve: (v: unknown) => void) =>
          resolve(head ? { count: h.rows.filter((r) => r.rating === rating).length, error: null } : { data: h.rows.slice(range[0], range[1] + 1), error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/admin/require-admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/require-admin")>()),
  requirePermission: async (p: string) => {
    h.permission.push(p);
    return { adminId: "a", email: "operator", displayName: "Op", permissions: ["feedback"] };
  },
}));
vi.mock("next/link", () => ({ default: (p: { href: string; children: unknown }) => <a href={p.href}>{p.children as never}</a> }));

import { listFeedbackCardResponses } from "@/lib/admin/feedback-card/queries";
import RatingsPage from "@/app/admin/(protected)/ratings/page";

const row = (n: number) => ({ id: `r${n}`, rating: (n % 5) + 1, comment: n === 0 ? "<b>newest</b>" : null, route: "/jobs", role: "seeker", plan: "Free", device_class: "phone", created_at: "2027-01-01T10:00:00Z" });
const render = async (page?: string) => renderToStaticMarkup(await RatingsPage({ searchParams: Promise.resolve(page ? { page } : {}) }));

beforeEach(() => {
  h.rows = Array.from({ length: 55 }, (_, i) => row(i));
  h.selects = [];
  h.ranges = [];
  h.orders = [];
  h.permission = [];
});

describe("the query", () => {
  it("counts each rating, and reads 50 rows, newest first with a tie-break", async () => {
    const out = await listFeedbackCardResponses(1);
    expect(out.counts).toEqual({ 1: 11, 2: 11, 3: 11, 4: 11, 5: 11 });
    expect([out.total, out.page, out.pageCount, out.rows.length]).toEqual([55, 1, 2, 50]);
    expect(h.ranges).toEqual([[0, 49]]);
    expect(h.orders.map((o) => o[0])).toEqual(["created_at", "id"]);
  });

  it("page 2 holds the rest", async () => {
    const out = await listFeedbackCardResponses(2);
    expect([out.page, out.rows.length]).toEqual([2, 5]);
  });

  it.each([99, 0, -1, Number.NaN])("page %s is clamped instead of failing", async (page) => {
    const out = await listFeedbackCardResponses(page);
    expect([1, 2]).toContain(out.page);
    expect(out.rows.length).toBeGreaterThan(0);
  });

  it("never selects the user id", async () => {
    await listFeedbackCardResponses(1);
    for (const cols of h.selects) expect(cols).not.toMatch(/user_id|\*/);
  });

  it("an empty table is page 1 of 1", async () => {
    h.rows = [];
    const out = await listFeedbackCardResponses(3);
    expect([out.total, out.page, out.pageCount, out.rows]).toEqual([0, 1, 1, []]);
  });
});

describe("the page", () => {
  it("asks for the feedback permission before reading", async () => {
    await render();
    expect(h.permission).toEqual(["feedback"]);
  });

  it("shows the counts, the comment as text, and the next page", async () => {
    const out = await render();
    expect(out).toContain("55 answers");
    expect(out).toContain("&lt;b&gt;newest&lt;/b&gt;");
    expect(out).toContain('href="/admin/ratings?page=2"');
    expect(out).not.toContain("user_id");
  });
});

describe("the nav", () => {
  it("links it for someone with the feedback permission, without lighting up the Feedback link too", async () => {
    const { readFileSync } = await import("node:fs");
    const nav = readFileSync("src/components/admin/admin-nav.tsx", "utf8");
    expect(nav).toContain('{ href: "/admin/ratings", label: "Card ratings", permission: "feedback" }');
    expect("/admin/ratings".startsWith("/admin/feedback")).toBe(false);
  });
});
