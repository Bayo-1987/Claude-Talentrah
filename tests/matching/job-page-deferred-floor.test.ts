/**
 * MATCH-SCORES-FLOOR-1 part 1b (c): the job page answers without waiting for the score cache. The real page function is called with a
 * database in which the floor's reads and deletes NEVER answer. It resolves anyway, and those statements start only in `after()`.
 */
import { describe, expect, it, vi } from "vitest";
import { makeFakeMatchDb } from "../support/fake-match-db";

const h = vi.hoisted(() => ({ admin: null as unknown, session: null as unknown, after: [] as Array<() => unknown> }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => h.admin }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.session }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    h.after.push(task);
  },
}));

import JobDetailPage from "@/app/(app)/jobs/[id]/page";

const USER = "00000000-0000-4000-8000-000000000001";
const JOB = "00000000-0000-4000-8000-0000000000aa";

const job = {
  id: JOB,
  source_type: "external",
  organization_id: null,
  organizations: null,
  title: "Welder",
  company_name: "Fixture Co",
  company_logo_url: null,
  description: "A real posting.",
  location: "Lagos, Nigeria",
  work_type: null,
  seniority: null,
  employment_type: null,
  years_experience_min: null,
  structured_jd: { skills: ["welding", "forklift", "plumbing", "carpentry"] },
  status: "open",
  posted_at: new Date().toISOString(),
  external_url: "https://example.test/job",
  external_source: "fixture",
  salary_min: null,
  salary_max: null,
  salary_currency: null,
  salary_unit: null,
  apply_email: null,
  expires_at: null,
  banner_path: null,
  import_feed_id: null,
};

const resume = { contact: {}, experience: [], education: [], projects: [], certifications: [], skills: ["sql"] };

/** The signed-in reader's client: every read answers at once. */
function sessionClient() {
  const db = makeFakeMatchDb({
    tables: {
      profiles: [{ id: USER }],
      job_postings: [job],
      resumes: [{ user_id: USER, is_base: true, structured_content: resume }],
    },
  });
  const from = (db.client as unknown as { from: (t: string) => unknown }).from;
  return {
    from: (table: string) => from(table),
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: { id: USER, email: null, app_metadata: {}, user_metadata: {} } }, error: null }) },
  };
}

describe("(c) the job page and the score cache", () => {
  it("answers while the floor's reads and deletes are still pending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const admin = makeFakeMatchDb({
      tables: { match_scores: [], applications: [], auto_apply_queue: [], country_default_events: [] },
      hang: ["select match_scores", "select applications", "select auto_apply_queue", "delete match_scores"],
    });
    h.admin = admin.client;
    h.session = sessionClient();

    const page = JobDetailPage({ params: Promise.resolve({ id: JOB }), searchParams: Promise.resolve({}) });
    const outcome = await Promise.race([page.then(() => "answered"), new Promise((r) => setTimeout(() => r("still waiting"), 3000))]);
    expect(outcome).toBe("answered");

    // Nothing of the floor's work was started for the response itself...
    expect(admin.of("select", "applications")).toHaveLength(0);
    expect(admin.of("delete", "match_scores")).toHaveLength(0);
    // ...it is queued for after it, and starting it does reach the protected reads, which never answer.
    expect(h.after).toHaveLength(1);
    void h.after[0]();
    await new Promise((r) => setTimeout(r, 50));
    expect(admin.of("select", "applications")).toHaveLength(1);
    expect(admin.of("select", "auto_apply_queue")).toHaveLength(1);
  }, 20_000);
});
