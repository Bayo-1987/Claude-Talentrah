/**
 * FEEDBACK-WIDGET-1, the first-apply trigger: every way a seeker can end up with an application, and every way that only looks like one.
 * Each test runs the REAL action as the signed-in seeker against a real database and then asks the check, having first asked it before the action (so a check that
 * always says yes fails every test, and one that always says no fails every "yes" path).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers, type TestUser } from "../support/auth";

const h = vi.hoisted(() => ({ client: null as unknown, start: "2020-01-01T00:00:00.000Z" }));

vi.mock("@/lib/supabase/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/supabase/server")>()), createClient: async () => h.client }));
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: vi.fn() }));
vi.mock("@/lib/feedback-card/start-date", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feedback-card/start-date")>()),
  get FIRST_APPLY_START_AT() {
    return h.start;
  },
}));

import { GET as goToCompanySite } from "../../src/app/(app)/jobs/[id]/go/route";
import { applyInAppAction, applyWithScreeningAction, markAppliedExternallyAction, toggleSaveAction } from "@/lib/applications/actions";
import { addManualEntryAction, updateStageAction } from "@/lib/applications/tracker-actions";
import { confirmAutoApplyAction } from "@/lib/auto-apply/actions";
import { checkFirstApplyAction } from "@/lib/feedback-card/first-apply";

type Seeker = Awaited<ReturnType<typeof createAuthedTestUser>>;

let seeker: Seeker;
let other: Seeker;
let owner: TestUser;
let orgId: string;
const jobs = {} as Record<"plain" | "screened" | "assessed" | "email" | "companySite" | "external" | "internalQueued", string>;
let yesNoQuestionId: string;
const COMPANY_SITE = "https://boards.greenhouse.io/feedbackcard/jobs/1";

const signIn = (who: Seeker | null) => {
  h.client = who ? who.client : { auth: { getUser: async () => ({ data: { user: null }, error: null }) } };
};
const applied = async () => (await checkFirstApplyAction()).applied;

function ok<T>(result: { data: T; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data;
}

async function makeJob(over: Record<string, unknown>): Promise<string> {
  const row = {
    source_type: "internal" as const,
    organization_id: orgId,
    company_name: "Feedbackcard",
    title: `Feedback-card fixture ${randomUUID().slice(0, 8)}`,
    description: "Fixture posting.",
    structured_jd: {},
    status: "open" as const,
    posted_at: new Date().toISOString(),
    dedup_fingerprint: randomUUID(),
    ...over,
  };
  return ok(await admin.from("job_postings").insert(row).select("id").single(), "job fixture")!.id;
}

/** The application row the action is meant to have written, read with the service role. */
async function application(jobId: string, userId = seeker.id) {
  return ok(await admin.from("applications").select("id, stage, applied_at").eq("user_id", userId).eq("job_posting_id", jobId).maybeSingle(), "application read");
}

/** A pending Auto-Apply match the confirm step will accept: an open job, a live score of 90 and three screenable tags. */
async function queueMatch(jobId: string, sourceType: "internal" | "external"): Promise<string> {
  ok(await admin.from("match_scores").upsert({ user_id: seeker.id, job_posting_id: jobId, score: 90, tier: "excellent", explanation: { matchedSkills: ["a", "b", "c"], missingSkills: [] } }, { onConflict: "user_id,job_posting_id" }), "score fixture");
  return ok(await admin.from("auto_apply_queue").insert({ user_id: seeker.id, job_posting_id: jobId, match_score: 90, tier: "excellent", source_type: sourceType }).select("id").single(), "queue fixture")!.id;
}

beforeAll(async () => {
  [seeker, other] = await Promise.all([createAuthedTestUser("feedback-card-seeker"), createAuthedTestUser("feedback-card-other")]);
  owner = await createAuthedTestUser("feedback-card-owner");
  orgId = ok(await admin.from("organizations").insert({ name: `Feedbackcard ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true, domain: `${randomUUID().slice(0, 12)}.example.test` }).select("id").single(), "org fixture")!.id;
  ok(await admin.from("organization_members").insert({ organization_id: orgId, user_id: owner.id, role: "owner" }), "membership fixture");
  jobs.plain = await makeJob({});
  jobs.screened = await makeJob({});
  jobs.assessed = await makeJob({});
  jobs.email = await makeJob({ apply_email: "jobs\u0040feedbackcard.example.test" });
  jobs.companySite = await makeJob({ apply_link: COMPANY_SITE, apply_link_kind: "ats", apply_link_host: "boards.greenhouse.io" });
  jobs.external = await makeJob({ source_type: "external", organization_id: null, external_url: "https://jobs.example.test/1", external_source: "fixture" });
  jobs.internalQueued = await makeJob({});
  yesNoQuestionId = ok(await admin.from("job_posting_screening_questions").insert({ job_posting_id: jobs.screened, question_text: "Do you have a permit?", question_type: "yes_no", expected_yes_no: true, sort_order: 0 }).select("id").single(), "question fixture")!.id;
  ok(await admin.from("job_posting_assessments").insert({ job_posting_id: jobs.assessed, organization_id: orgId, title: "Task", instructions: "Do the thing.", required: false }), "assessment fixture");
}, 120_000);

beforeEach(async () => {
  h.start = "2020-01-01T00:00:00.000Z";
  for (const table of ["auto_apply_queue", "match_scores", "applications"] as const) {
    ok(await admin.from(table).delete().in("user_id", [seeker.id, other.id]), `clear ${table}`);
  }
  signIn(seeker);
});

afterAll(async () => {
  ok(await admin.from("applications").delete().in("user_id", [seeker.id, other.id]), "clear applications");
  if (orgId) {
    ok(await admin.from("job_postings").delete().in("id", Object.values(jobs)), "clear jobs");
    ok(await admin.from("organizations").delete().eq("id", orgId), "clear org");
  }
  await deleteTestUsers([seeker.id, other.id, owner.id]);
}, 120_000);

describe("paths that are a first apply", () => {
  it("(a) the job page's one-click Apply", async () => {
    expect(await applied()).toBe(false);
    await applyInAppAction(jobs.plain, "none");
    expect(await application(jobs.plain)).toMatchObject({ stage: "applied" });
    expect(await applied()).toBe(true);
  });

  it("(b) the feed card's one-click Apply (same action, bound with the feed's country state)", async () => {
    expect(await applied()).toBe(false);
    await applyInAppAction.bind(null, jobs.plain, "kept")();
    expect(await applied()).toBe(true);
  });

  it("(c) a screening answer that saves", async () => {
    expect(await applied()).toBe(false);
    expect(await applyWithScreeningAction(jobs.screened, "none", [{ questionId: yesNoQuestionId, answerYesNo: true }])).toEqual({ ok: true });
    expect(await applied()).toBe(true);
  });

  it("(c) an assessment response that saves", async () => {
    expect(await applied()).toBe(false);
    expect(await applyWithScreeningAction(jobs.assessed, "none", [], { responseText: "Done." })).toEqual({ ok: true });
    expect(await applied()).toBe(true);
  });

  it("(d) the application is saved but saving the answers fails: the person has applied", async () => {
    expect(await applied()).toBe(false);
    // An answer the database cannot read as yes or no: the application is written first, then the answers function raises.
    const result = await applyWithScreeningAction(jobs.screened, "none", [{ questionId: yesNoQuestionId, answerYesNo: "maybe" as unknown as boolean }]);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("couldn't save your answers") });
    expect(await applied()).toBe(true);
  });

  it("(e) the application is saved but saving the assessment fails: the person has applied", async () => {
    expect(await applied()).toBe(false);
    const result = await applyWithScreeningAction(jobs.plain, "none", [], { responseText: "There is no assessment here." });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("couldn't save your assessment response") });
    expect(await applied()).toBe(true);
  });

  it('(f) "Mark as applied" on an external job', async () => {
    expect(await applied()).toBe(false);
    await markAppliedExternallyAction(jobs.external, "none");
    expect(await applied()).toBe(true);
  });

  it("(g) an Auto-Apply that is submitted", async () => {
    expect(await applied()).toBe(false);
    const queueId = await queueMatch(jobs.internalQueued, "internal");
    expect(await confirmAutoApplyAction(queueId)).toMatchObject({ ok: true, outcome: "submitted" });
    expect(await applied()).toBe(true);
  });

  it("(h) an Auto-Apply handed off to the source site is not an apply until it is marked applied", async () => {
    expect(await applied()).toBe(false);
    const queueId = await queueMatch(jobs.external, "external");
    expect(await confirmAutoApplyAction(queueId)).toMatchObject({ ok: true, outcome: "handed_off" });
    expect(await application(jobs.external)).toMatchObject({ stage: "saved", applied_at: null });
    expect(await applied()).toBe(false);
    await markAppliedExternallyAction(jobs.external, "none");
    expect(await applied()).toBe(true);
  });

  it("(i) a saved Talentrah job moved to applied in the tracker", async () => {
    await toggleSaveAction(jobs.plain);
    const saved = await application(jobs.plain);
    expect(saved).toMatchObject({ stage: "saved", applied_at: null });
    expect(await applied()).toBe(false);
    const form = new FormData();
    form.set("stage", "applied");
    form.set("expectedStage", "saved");
    expect(await updateStageAction(saved!.id, { status: "idle" }, form)).toMatchObject({ status: "success" });
    expect(await applied()).toBe(true);
  });
});

describe("things that are not a first apply", () => {
  it("(j) a job typed into the tracker by hand, even as applied", async () => {
    expect(await applied()).toBe(false);
    const form = new FormData();
    form.set("companyName", "Somewhere Else");
    form.set("title", "Analyst");
    form.set("stage", "applied");
    expect(await addManualEntryAction({ status: "idle" }, form)).toMatchObject({ status: "success" });
    const rows = ok(await admin.from("applications").select("job_posting_id, applied_at").eq("user_id", seeker.id), "manual read")!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ job_posting_id: null, applied_at: expect.any(String) });
    expect(await applied()).toBe(false);
  });

  it("(k) a rejected apply", async () => {
    await expect(applyInAppAction(jobs.email, "none")).rejects.toThrow();
    expect(await application(jobs.email)).toBeNull();
    expect(await applied()).toBe(false);
  });

  it('(l) following "Apply on company site" alone', async () => {
    const response = await goToCompanySite(new Request(`http://localhost/jobs/${jobs.companySite}/go`), { params: Promise.resolve({ id: jobs.companySite }) });
    expect(response.headers.get("location")).toBe(COMPANY_SITE);
    expect(await applied()).toBe(false);
  });

  it("(m) an application made before the start date", async () => {
    h.start = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await applyInAppAction(jobs.plain, "none");
    expect(await applied()).toBe(false);
    h.start = "2020-01-01T00:00:00.000Z";
    expect(await applied()).toBe(true); // the control: the same row counts once the start date is behind it
  });

  it("(n) another person's application", async () => {
    signIn(other);
    await applyInAppAction(jobs.plain, "none");
    expect(await applied()).toBe(true);
    signIn(seeker);
    expect(await applied()).toBe(false);
  });

  it("signed out", async () => {
    await applyInAppAction(jobs.plain, "none");
    signIn(null);
    expect(await applied()).toBe(false);
    signIn(seeker);
    expect(await applied()).toBe(true);
  });
});
