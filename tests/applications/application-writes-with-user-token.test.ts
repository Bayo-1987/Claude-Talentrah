/**
 * Every app path that writes public.applications with the person's own token, run for real against the local database. These
 * guard the column grants of migration 0292: a column left ungranted shows up here as a failed write.
 * (Auto-Apply writes with the service role, which the grants do not cover.) Only Next's request helpers and side effects are stubbed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers } from "../support/auth";
import { deleteOrgsCascade, deletePostingsCascade } from "../support/delete-orgs";

const h = vi.hoisted(() => ({ client: null as unknown, userId: "" }));

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/supabase/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/supabase/server")>()), createClient: async () => h.client }));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), requireUserId: async () => h.userId }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/analytics/posthog")>()), captureEvent: () => {} }));
vi.mock("@/lib/jobs/country-events", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/jobs/country-events")>()), logCountryDefaultEvent: async () => {} }));

import { applyInAppAction, applyWithScreeningAction, markAppliedExternallyAction, toggleSaveAction } from "@/lib/applications/actions";
import { addManualEntryAction, updateStageAction } from "@/lib/applications/tracker-actions";
import { POST as saveNotes } from "@/app/api/tracker/notes/route";

type Seeker = Awaited<ReturnType<typeof createAuthedTestUser>>;
let seeker: Seeker;
let owner: Seeker;
let orgId: string;
const job = {} as Record<"plain" | "gated" | "outside", string>;
let questionId: string;
const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();

async function posting(over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, title: `Token write role ${randomUUID().slice(0, 6)}`, company_name: "Fixture Co", description: "Fixture.", dedup_fingerprint: randomUUID(), status: "open", posted_at: OLD, ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

beforeAll(async () => {
  [seeker, owner] = await Promise.all([createAuthedTestUser("token-write-seeker"), createAuthedTestUser("token-write-owner")]);
  h.client = seeker.client;
  h.userId = seeker.id;
  const org = await admin.from("organizations").insert({ name: `Token writes ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true }).select("id").single();
  if (org.error) throw org.error;
  orgId = org.data.id;
  job.plain = await posting();
  job.gated = await posting();
  job.outside = await posting({ source_type: "external", organization_id: null, external_url: "https://example.test/job" });
  const resume = await admin.from("resumes").insert({ user_id: seeker.id, title: "Base", is_base: true, source: "uploaded", structured_content: { skills: ["Welding"] } } as never);
  if (resume.error) throw resume.error;
  const question = await admin
    .from("job_posting_screening_questions")
    .insert({ job_posting_id: job.gated, question_text: "Invented question", question_type: "yes_no", expected_yes_no: true, required: true })
    .select("id")
    .single();
  if (question.error) throw question.error;
  questionId = question.data.id;
});

afterAll(async () => {
  await deletePostingsCascade(admin, [job.outside]);
  await deleteOrgsCascade(admin, [orgId]);
  await deleteTestUsers([seeker.id, owner.id]);
});

beforeEach(async () => {
  const gone = await admin.from("applications").delete().eq("user_id", seeker.id);
  if (gone.error) throw gone.error;
});

const mine = async () => {
  const { data, error } = await admin.from("applications").select("id, job_posting_id, stage, source, applied_at, notes, screening_passed, resume_id").eq("user_id", seeker.id);
  if (error) throw error;
  return data;
};
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe("app writes with the person's own token", () => {
  it("saving a job, and removing it", async () => {
    await toggleSaveAction(job.plain);
    expect(await mine()).toMatchObject([{ stage: "saved", job_posting_id: job.plain }]);
    await toggleSaveAction(job.plain);
    expect(await mine()).toEqual([]);
  });

  it("applying, on a new card and on a saved one", async () => {
    await applyInAppAction(job.plain, "none");
    expect(await mine()).toMatchObject([{ stage: "applied", source: "internal_apply" }]);
    await admin.from("applications").delete().eq("user_id", seeker.id);
    await toggleSaveAction(job.plain);
    await applyInAppAction(job.plain, "none");
    expect(await mine()).toMatchObject([{ stage: "applied", source: "internal_apply" }]);
    expect((await mine())[0]!.resume_id).not.toBeNull();
  });

  it("applying with screening answers, where the database records the result", async () => {
    expect(await applyWithScreeningAction(job.gated, "none", [{ questionId, answerYesNo: true }])).toEqual({ ok: true });
    expect(await mine()).toMatchObject([{ stage: "applied", screening_passed: true }]);
  });

  it("marking as applied, on a new card and on a saved one", async () => {
    await markAppliedExternallyAction(job.outside, "none");
    expect(await mine()).toMatchObject([{ stage: "applied", source: "manual" }]);
    await admin.from("applications").delete().eq("user_id", seeker.id);
    await toggleSaveAction(job.outside);
    await markAppliedExternallyAction(job.outside, "none");
    expect(await mine()).toMatchObject([{ stage: "applied" }]);
  });

  it("adding a job to the tracker by hand, moving it, and saving a note on it", async () => {
    const added = await addManualEntryAction({ status: "idle" } as never, form({ companyName: "Fixture Co", title: "By hand", stage: "applied", notes: "first note" }));
    expect(added.status).not.toBe("error");
    const [row] = await mine();
    expect(row).toMatchObject({ job_posting_id: null, stage: "applied", notes: "first note" });
    const moved = await updateStageAction(row!.id, { status: "idle" } as never, form({ stage: "interviewing", expectedStage: "applied" }));
    expect(moved.status).not.toBe("error");
    const response = await saveNotes(new Request("http://localhost/api/tracker/notes", { method: "POST", body: JSON.stringify({ applicationId: row!.id, notes: "second note" }) }));
    expect(response.status).toBe(200);
    expect(await mine()).toMatchObject([{ stage: "interviewing", notes: "second note" }]);
  });
});
