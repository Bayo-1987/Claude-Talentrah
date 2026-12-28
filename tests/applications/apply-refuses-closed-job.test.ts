/**
 * CLOSED-JOB-APPLY: the three apply server actions refuse a posting that is closed or removed BEFORE they write anything, so a page loaded before the posting closed, or a
 * direct call, records no application. Supabase and the helpers around the write are faked; the actions are the real ones. Draft and open are unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  posting: null as null | { status: string; apply_email?: string | null; expires_at?: string | null },
  postingError: null as null | { message: string },
  existing: null as null | { id: string },
  writes: [] as string[],
  rpcs: [] as string[],
}));

function chain(table: string): Record<string, unknown> {
  // As the API does: a column that was not selected is not in the answer.
  let columns: string | null = null;
  const selected = (row: Record<string, unknown> | null) => (row && columns ? Object.fromEntries(columns.split(",").map((c) => [c.trim(), row[c.trim()]])) : row);
  const result = () => {
    if (table === "job_postings") return { data: h.postingError ? null : selected(h.posting), error: h.postingError };
    if (table === "resumes") return { data: { id: "resume-1" }, error: null };
    return { data: h.existing, error: null };
  };
  const c: Record<string, unknown> = new Proxy({}, {
    get: (_t, p) => {
      if (p === "then") return (res: (v: unknown) => unknown) => res(result());
      if (p === "maybeSingle") return async () => result();
      if (p === "single") return async () => ({ data: { id: "application-1" }, error: null });
      return (...args: unknown[]) => {
        if (p === "select" && typeof args[0] === "string") columns = args[0];
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") h.writes.push(`${String(p)}:${table}`);
        return c;
      };
    },
  });
  return c;
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    from: (t: string) => chain(t),
    rpc: async (name: string) => (h.rpcs.push(name), { error: null }),
  }),
}));
vi.mock("@/lib/applications/job-snapshot", () => ({ loadJobSnapshot: async () => null }));
vi.mock("@/lib/jobs/country-events", () => ({ logCountryDefaultEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/ads/promoted", () => ({ findActiveCampaignForJobPosting: async () => null, recordAdEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/matching/compute-and-store", () => ({ computeAndStoreApplicationMatchScore: vi.fn(async () => {}) }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/analytics/posthog")>()), captureEvent: vi.fn() }));
vi.mock("@/lib/screening/farah-review", () => ({ runFarahScreeningReview: vi.fn(async () => {}) }));
vi.mock("@/lib/employer/new-applicants/instant", () => ({ notifyFirstApplicant: vi.fn(async () => {}) }));
vi.mock("@/lib/employer/new-applicants/deps", () => ({ defaultInstantDeps: () => ({}) }));

import { applyInAppAction, applyWithScreeningAction, markAppliedExternallyAction } from "@/lib/applications/actions";

/** Invented, and built at run time so no address is written into the source. */
const ADDRESS = ["careers", "example.test"].join("@");

const CLOSED = "This posting is no longer open.";

beforeEach(() => {
  h.posting = { status: "open" };
  h.postingError = null;
  h.existing = null;
  h.writes = [];
  h.rpcs = [];
});

/** A form action has no way to show a thrown message in production, so it sends the seeker to the job page, which says the posting is closed. */
async function sentBackToTheJobPage(action: Promise<unknown>) {
  const error = (await action.then(
    () => null,
    (e: unknown) => e,
  )) as { digest?: string } | null;
  expect(error?.digest, "the action redirects").toMatch(/^NEXT_REDIRECT;/);
  expect(error!.digest!.split(";")[2]).toBe("/jobs/job-1");
}

const PAST = new Date(Date.now() - 3_600_000).toISOString();
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

const NOT_APPLYABLE: Array<[string, typeof h.posting]> = [
  // EXPIRED-AT-READ: still 'open' in the database (the sweep has not run), and past its date.
  ["open but past its closing date", { status: "open", expires_at: PAST }],
  ["closed", { status: "closed" }],
  ["removed", { status: "removed" }],
  ["one the seeker cannot read (removed postings are hidden from them)", null],
  ["closed and taking email", { status: "closed", apply_email: ADDRESS }],
];

describe.each(NOT_APPLYABLE)("a posting that is %s", (_name, posting) => {
  beforeEach(() => {
    h.posting = posting;
  });

  it("applyInAppAction writes nothing and sends the seeker to the job page", async () => {
    await sentBackToTheJobPage(applyInAppAction("job-1", "none"));
    expect(h.writes).toEqual([]);
  });

  it("markAppliedExternallyAction writes nothing and sends the seeker to the job page", async () => {
    await sentBackToTheJobPage(markAppliedExternallyAction("job-1", "none"));
    expect(h.writes).toEqual([]);
  });

  it("applyWithScreeningAction answers with the plain sentence and saves no application, answer or response", async () => {
    const result = await applyWithScreeningAction("job-1", "none", [{ questionId: "q-1", answerYesNo: true }], { responseText: "x" });
    expect(result).toEqual({ ok: false, error: CLOSED });
    expect(h.writes).toEqual([]);
    expect(h.rpcs).toEqual([]);
  });

  it("leaves an application already recorded exactly as it was", async () => {
    h.existing = { id: "application-old" };
    await sentBackToTheJobPage(markAppliedExternallyAction("job-1", "none"));
    await sentBackToTheJobPage(applyInAppAction("job-1", "none"));
    expect(h.writes).toEqual([]);
  });
});

describe("markAppliedExternallyAction fails closed when the posting cannot be read", () => {
  it("throws the try-again line, not the database's text, and writes nothing", async () => {
    h.postingError = { message: 'raw database text "zz_marker_9921"' };
    await expect(markAppliedExternallyAction("job-1", "none")).rejects.toThrow("Couldn't check this job. Please try again");
    await expect(markAppliedExternallyAction("job-1", "none")).rejects.not.toThrow(/zz_marker_9921/);
    expect(h.writes).toEqual([]);
  });
});

describe("the closing date's exact instant", () => {
  const INSTANT = "2026-12-28T12:00:00.000Z";
  afterEach(() => vi.useRealTimers());

  it("is already closed at that instant, and open one millisecond before", async () => {
    h.posting = { status: "open", expires_at: INSTANT };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(INSTANT) });
    await sentBackToTheJobPage(applyInAppAction("job-1", "none"));
    await sentBackToTheJobPage(markAppliedExternallyAction("job-1", "none"));
    expect(h.writes).toEqual([]);
    vi.setSystemTime(new Date(Date.parse(INSTANT) - 1));
    await applyInAppAction("job-1", "none");
    expect(h.writes).toEqual(["insert:applications"]);
  });
});

describe.each([
  ["an open posting", { status: "open" }],
  ["an open posting with no closing date", { status: "open", expires_at: null }],
  ["an open posting with a closing date ahead", { status: "open", expires_at: FUTURE }],
  ["an draft posting", { status: "draft" }],
])("%s behaves as before", (_name, posting) => {
  beforeEach(() => {
    h.posting = posting;
  });

  it("all three record the application", async () => {
    await applyInAppAction("job-1", "none");
    await markAppliedExternallyAction("job-1", "none");
    expect(await applyWithScreeningAction("job-1", "none", [])).toEqual({ ok: true });
    expect(h.writes).toEqual(["insert:applications", "insert:applications", "insert:applications"]);
  });
});
