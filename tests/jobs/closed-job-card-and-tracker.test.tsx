/**
 * CLOSED-JOB-APPLY: the two other screens that can show a closed posting with a way to apply.
 *  - The feed card. The feed asks for open postings only, but the Saved tab reads ids and rows separately, so a posting closed in between would reach the card.
 *  - The Job Tracker, whose "Job posting" link goes to the employer's own page.
 * (The Saved tab's closed card is in saved-entry-card.test.tsx.) Every row and address here is invented.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JobCard } from "@/components/jobs/job-card";
import type { Tables } from "@/lib/supabase/types";
import { makeFakeMatchDb } from "../support/fake-match-db";

const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.session }));
vi.mock("@/components/tracker/tracker-card", () => ({
  TrackerCard: ({ entry }: { entry: { id: string; url: string | null } }) => <i>{`${entry.id}=${entry.url ?? "no-link"};`}</i>,
}));
vi.mock("@/components/tracker/manual-entry-form", () => ({ ManualEntryForm: () => null }));
vi.mock("@/components/tracker/stage-filter-bar", () => ({ StageFilterBar: () => null }));

import TrackerPage from "@/app/(app)/tracker/(list)/page";

/** Invented, and built at run time so no address is written into the source. */
const ADDRESS = ["careers", "example.test"].join("@");

function card(over: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const job = { id: "job-1", title: "Support Lead", company_name: "Acme", description: "A real posting.", location: "Lagos", work_type: null, seniority: null, external_url: null, status: "open", source_type: "internal", posted_at: "2026-11-01T00:00:00.000Z", last_checked_at: null, import_feed_id: null, ...over };
  return renderToStaticMarkup(
    <JobCard
      job={job as unknown as Tables<"job_postings">}
      score={75}
      isSaved={false}
      applicationStage={null}
      explanation={{ matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" }}
      origin="https://talentrah.test"
      countryState="none"
      hasBaseResume={true}
      applicantCount={null}
      {...extra}
    />,
  );
}

const ANY_WAY_TO_APPLY = /Apply on company site|Apply by email|Or apply by email|mailto:|Mark as applied|Add a resume to apply|See how to apply|>Apply<\/button>|\/go"|careers\.acme\.test/;
const CARDS: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
  ["link-out with a link and an address", { source_type: "external", external_url: "https://careers.acme.test/1", apply_email: ADDRESS }, {}],
  ["link-out with neither", { source_type: "external" }, {}],
  ["email", { apply_email: ADDRESS }, {}],
  ["career-site link", { apply_link_kind: "company", apply_link_host: "careers.acme.test" }, {}],
  ["no resume", {}, { hasBaseResume: false }],
  ["in-app", {}, {}],
];

describe.each(CARDS)("the feed card, %s", (_name, job, extra) => {
  it("open: offers a way to apply, and Save", () => {
    const html = card(job, extra);
    expect(html).toMatch(ANY_WAY_TO_APPLY);
    expect(html).toContain('aria-label="Save"');
    expect(html).not.toContain("no longer open");
  });

  it.each(["closed", "removed"])("%s: no way to apply, no new Save, and it says why", (status) => {
    const html = card({ ...job, status }, extra);
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
    expect(html).not.toContain('aria-label="Save"');
    expect(html).toContain("This posting is no longer open.");
  });

  it.each(["closed", "removed"])("%s and saved: the save can still be removed", (status) => {
    const html = card({ ...job, status }, { ...extra, isSaved: true });
    expect(html).toContain('aria-label="Unsave"');
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
  });

  it.each(["closed", "removed"])("%s and applied: the Applied mark stays", (status) => {
    const html = card({ ...job, status }, { ...extra, applicationStage: "applied" });
    expect(html).toMatch(/>Applied<\/span>/);
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
  });

  it("open but past its closing date (EXPIRED-AT-READ): no way to apply, no new Save, it says why, and no 'Closes' line", () => {
    const html = card({ ...job, expires_at: new Date(Date.now() - 60_000).toISOString(), expires_at_source: "stated" }, extra);
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
    expect(html).not.toContain('aria-label="Save"');
    expect(html).toContain("This posting is no longer open.");
    expect(html).not.toMatch(/Closes \d/);
  });

  it("open with a closing date ahead: offers a way to apply, Save, and the 'Closes' line", () => {
    const html = card({ ...job, expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(), expires_at_source: "stated" }, extra);
    expect(html).toMatch(ANY_WAY_TO_APPLY);
    expect(html).toContain('aria-label="Save"');
    expect(html).toMatch(/Closes \d/);
  });
});

describe("the Job Tracker's link to the employer's page", () => {
  const USER = "00000000-0000-4000-8000-000000000001";
  const LINK = "https://careers.acme.test/job";
  const row = (id: string, jobPostingId: string | null, job: unknown, stage = "applied") => ({
    id,
    user_id: USER,
    stage,
    applied_at: null,
    notes: null,
    updated_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
    job_posting_id: jobPostingId,
    manual_job_snapshot: { companyName: "Acme", title: "Lead", url: LINK },
    resume_id: null,
    cover_letter_id: null,
    resume_snapshot: null,
    cover_letter_snapshot: null,
    application_stage_events: [],
    job_postings: job,
  });
  const job = (status: string, expires_at: string | null = null) => ({ company_name: "Acme", title: "Lead", location: null, external_url: LINK, status, expires_at });

  async function tracker(rows: unknown[]): Promise<string> {
    const db = makeFakeMatchDb({ tables: { profiles: [{ id: USER, referral_code: "r" }], applications: rows as never[] } });
    const from = (db.client as unknown as { from: (t: string) => unknown }).from;
    h.session = {
      from: (table: string) => from(table),
      rpc: async () => ({ data: [], error: null }),
      auth: { getUser: async () => ({ data: { user: { id: USER, email: null, app_metadata: {}, user_metadata: {} } }, error: null }) },
    };
    return renderToStaticMarkup(await TrackerPage({ searchParams: Promise.resolve({}) }));
  }

  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

  it("is kept for an open posting, a draft and a job the user typed in", async () => {
    const html = await tracker([row("open", "p1", job("open")), row("draft", "p2", job("draft")), row("manual", null, null)]);
    for (const id of ["open", "draft", "manual"]) expect(html).toContain(`${id}=${LINK};`);
  });

  it("is dropped for an open posting past its closing date, and kept when the date is ahead (EXPIRED-AT-READ)", async () => {
    const html = await tracker([
      row("expired", "p1", job("open", new Date(Date.now() - 60_000).toISOString())),
      row("ahead", "p2", job("open", new Date(Date.now() + 86_400_000).toISOString())),
    ]);
    expect(html).toContain("expired=no-link;");
    expect(html).toContain(`ahead=${LINK};`);
  });

  it("is dropped for a closed or removed posting, and for one the seeker can no longer read", async () => {
    // A removed posting is hidden from the seeker by row level security: the join comes back empty and only the stored snapshot is left.
    const html = await tracker([row("closed", "p1", job("closed")), row("removed", "p2", job("removed")), row("hidden", "p3", null, "saved")]);
    for (const id of ["closed", "removed", "hidden"]) expect(html).toContain(`${id}=no-link;`);
    expect(html).not.toContain(LINK);
  });
});
