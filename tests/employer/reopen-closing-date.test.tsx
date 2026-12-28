/**
 * EXPIRED-AT-READ, the employer's side. A job past its closing date is treated as closed at once, so (1) Jobs Posted says "Closing date passed" and offers Reopen, and (2) Reopen gives it a new date,
 * 7 days from now, ONLY when the old one has passed: a date still ahead, or no date, is left exactly as the employer set it. The action is the real one; the database is a small in-memory fake that
 * applies the filters of an UPDATE, so a write that should not match really changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ row: {} as Row, writes: [] as Array<{ by: "session" | "service"; payload: Row; matched: boolean }> }));

function updates(by: "session" | "service") {
  return {
    update(payload: Row) {
      const tests: Array<(r: Row) => boolean> = [];
      const run = () => {
        const matched = tests.every((t) => t(h.row));
        h.writes.push({ by, payload, matched });
        if (matched) Object.assign(h.row, payload);
        return { data: matched ? [{ id: h.row.id }] : [], error: null };
      };
      const q = {
        eq: (column: string, value: unknown) => (tests.push((r) => r[column] === value), q),
        // As the database compares: a null is never <= anything.
        lte: (column: string, value: string) => (tests.push((r) => r[column] !== null && Date.parse(r[column] as string) <= Date.parse(value)), q),
        select: () => q,
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return q;
    },
  };
}

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: vi.fn() }));
vi.mock("@/lib/embed/revalidate", () => ({ revalidateEmbed: vi.fn() }));
vi.mock("@/lib/employer/membership", () => ({ requireEmployer: async () => ({ organization: { id: "org-1" } }) }));
vi.mock("@/lib/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/server")>()),
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) }, from: () => updates("session") }),
}));
vi.mock("@/lib/supabase/service-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service-role")>()),
  createServiceRoleClient: () => ({ from: () => updates("service") }),
}));

import { setJobStatusAction } from "@/lib/employer/actions";
import { PostedJobRow, type PostedJob } from "@/components/employer/posted-job-row";

const NOW = new Date("2026-12-28T12:00:00.000Z");
const PAST = "2026-12-27T23:59:59.999Z";
const AHEAD = "2027-01-15T23:59:59.999Z";
const SEVEN_DAYS_ON = "2027-01-04T12:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  h.writes = [];
});
afterEach(() => vi.useRealTimers());

const job = (status: string, expires_at: string | null): Row => ({ id: "job-1", organization_id: "org-1", status, expires_at, closed_at: status === "closed" ? PAST : null, closing_date_source: "chosen", expires_at_source: "stated" });

describe("Reopen", () => {
  it.each(["closed", "open"])("a %s job whose date has passed gets a new one 7 days from now, recorded as a default date, not a stated one", async (status) => {
    h.row = job(status, PAST);
    await setJobStatusAction("job-1", "open");
    expect(h.row).toMatchObject({ status: "open", expires_at: SEVEN_DAYS_ON, closed_at: null, closing_date_source: "default", expires_at_source: "default" });
  });

  it("a date exactly now counts as past", async () => {
    h.row = job("closed", NOW.toISOString());
    await setJobStatusAction("job-1", "open");
    expect(h.row.expires_at).toBe(SEVEN_DAYS_ON);
  });

  it.each([["a date ahead", AHEAD], ["no date", null]])("with %s the date and its source are left as they are", async (_name, expires_at) => {
    h.row = job("closed", expires_at);
    await setJobStatusAction("job-1", "open");
    expect(h.row).toMatchObject({ status: "open", expires_at, closed_at: null, closing_date_source: "chosen", expires_at_source: "stated" });
    for (const w of h.writes.filter((x) => x.matched)) expect(Object.keys(w.payload)).not.toContain("expires_at");
  });

  it("the new date is written by the employer's own session, in the same statement as the status, so their rights decide it", async () => {
    h.row = job("closed", PAST);
    await setJobStatusAction("job-1", "open");
    expect(h.writes[0]).toMatchObject({ by: "session", matched: true, payload: { status: "open", expires_at: SEVEN_DAYS_ON } });
  });

  it("another organisation's job is not touched", async () => {
    h.row = { ...job("closed", PAST), organization_id: "org-2" };
    await setJobStatusAction("job-1", "open");
    expect(h.row).toMatchObject({ status: "closed", expires_at: PAST });
    expect(h.writes.every((w) => !w.matched)).toBe(true);
  });

  it("Close is unchanged: the status and closed_at only, never the date", async () => {
    h.row = job("open", PAST);
    await setJobStatusAction("job-1", "closed");
    expect(h.row).toMatchObject({ status: "closed", expires_at: PAST, closed_at: NOW.toISOString() });
  });
});

describe("Jobs Posted", () => {
  const BASE: PostedJob = {
    id: "11111111-1111-1111-1111-111111111111", title: "Backend Engineer", location: "Lagos", status: "open", expiresAt: null, removalReason: null, postedAt: NOW.toISOString(),
    applicationCount: 0, workType: null, employmentType: null, unlistedAt: null, adminReviewRequestedAt: null, adminReviewDecision: null,
  };
  const render = (over: Partial<PostedJob>) => renderToStaticMarkup(<PostedJobRow job={{ ...BASE, ...over }} orgVerified={true} origin="https://talentrah.example" />);
  const button = (html: string) => /<button type="submit"[^>]*>(Close|Reopen)<\/button>/.exec(html)?.[1];

  it("an open job past its date says 'Closing date passed' and offers Reopen", () => {
    const html = render({ expiresAt: PAST });
    expect(html).toContain("Closing date passed");
    expect(button(html)).toBe("Reopen");
    // Still the database's 'open' row, so the confirmed delete (closed rows only) is not offered yet.
    expect(html).not.toContain("/delete");
  });

  it.each([["a date ahead", AHEAD], ["no date", null]])("with %s there is no label, and the button is Close", (_name, expiresAt) => {
    const html = render({ expiresAt });
    expect(html).not.toContain("Closing date passed");
    expect(button(html)).toBe("Close");
  });

  it("a closed job keeps its own badge and buttons, with no second label", () => {
    const html = render({ status: "closed", expiresAt: PAST });
    expect(html).not.toContain("Closing date passed");
    expect(button(html)).toBe("Reopen");
  });

  it("the page reads the date, passes it to the row, and does not count a past job as open", () => {
    const src = readFileSync(path.join(process.cwd(), "src/app/employer/jobs/page.tsx"), "utf8").replace(/\s+/g, " ");
    expect(src).toMatch(/\.select\( "id, title, location, status, expires_at, /);
    expect(src).toContain("expiresAt: job.expires_at,");
    expect(src).toContain("const openCount = rows.filter((r) => isOpen({ status: r.status, expires_at: r.expiresAt })).length;");
  });
});
