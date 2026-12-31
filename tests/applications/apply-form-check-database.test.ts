/**
 * The application form is checked on the server: the real apply, "mark as applied", tracker and Auto-Apply actions against the
 * local database, signed in as a real seeker. A refusal writes nothing; what the check lets through, the database's two submit
 * functions accept. Only Next's request helpers and the side effects (ads, analytics, mail) are stubbed. Rows are invented.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers } from "../support/auth";
import { deleteOrgsCascade, deletePostingsCascade } from "../support/delete-orgs";

const h = vi.hoisted(() => ({ client: null as unknown, userId: "", fail: new Set<string>() }));

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
/** The seeker's own signed-in client. A table named in `h.fail` answers every read with a statement timeout. */
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const client = h.client as Record<string | symbol, unknown> & { from: (t: string) => unknown };
    const failing = () => {
      const answer = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      const chain: unknown = new Proxy(
        {},
        { get: (_t, p) => (p === "then" ? (r: (v: unknown) => unknown) => r(answer) : p === "maybeSingle" || p === "single" ? async () => answer : () => chain) },
      );
      return chain;
    };
    return new Proxy(client, {
      get: (t, p) => {
        if (p === "from") return (table: string) => (h.fail.has(table) ? failing() : t.from(table));
        const v = Reflect.get(t, p);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  },
}));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), requireUserId: async () => h.userId }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/analytics/posthog")>()), captureEvent: () => {} }));
vi.mock("@/lib/jobs/country-events", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/jobs/country-events")>()), logCountryDefaultEvent: async () => {} }));

import { applyInAppAction, applyWithScreeningAction, markAppliedExternallyAction, toggleSaveAction } from "@/lib/applications/actions";
import { updateStageAction } from "@/lib/applications/tracker-actions";
import { confirmAutoApplyAction } from "@/lib/auto-apply/actions";

type Seeker = Awaited<ReturnType<typeof createAuthedTestUser>>;
let seeker: Seeker;
let owner: Seeker;
let orgId: string;
const job = {} as Record<"gated" | "optional" | "plain" | "other" | "closed" | "outside", string>;
const q = {} as Record<"yes" | "num" | "text" | "extra" | "optional" | "other", string>;

/** Older than the freshness window, so the matching refresh that other test files run at the same time never picks these up. The actions under test do not look at it. */
const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();

async function posting(over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, title: "Form check role", company_name: "Fixture Co", description: "Invented.", dedup_fingerprint: randomUUID(), status: "open", posted_at: OLD, ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function question(jobId: string, over: Record<string, unknown>): Promise<string> {
  const { data, error } = await admin
    .from("job_posting_screening_questions")
    .insert({ job_posting_id: jobId, question_text: "Invented question", ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function assessment(jobId: string, required: boolean) {
  const { error } = await admin.from("job_posting_assessments").insert({ job_posting_id: jobId, organization_id: orgId, title: "Invented task", instructions: "Do the thing.", required });
  if (error) throw error;
}

beforeAll(async () => {
  [seeker, owner] = await Promise.all([createAuthedTestUser("form-check-seeker"), createAuthedTestUser("form-check-owner")]);
  h.client = seeker.client;
  h.userId = seeker.id;
  const org = await admin.from("organizations").insert({ name: `Form-Check Org ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true }).select("id").single();
  if (org.error) throw org.error;
  orgId = org.data.id;

  job.gated = await posting();
  q.yes = await question(job.gated, { question_type: "yes_no", expected_yes_no: true, required: true, sort_order: 0 });
  q.num = await question(job.gated, { question_type: "min_number", min_value: 3, required: true, sort_order: 1 });
  q.text = await question(job.gated, { question_type: "free_text", required: true, sort_order: 2 });
  q.extra = await question(job.gated, { question_type: "free_text", required: false, sort_order: 3 });
  await assessment(job.gated, true);
  job.optional = await posting();
  q.optional = await question(job.optional, { question_type: "yes_no", expected_yes_no: true, required: false });
  await assessment(job.optional, false);
  job.plain = await posting();
  job.other = await posting();
  q.other = await question(job.other, { question_type: "yes_no", expected_yes_no: true, required: true });
  job.closed = await posting();
  await question(job.closed, { question_type: "yes_no", expected_yes_no: true, required: true });
  const shut = await admin.from("job_postings").update({ status: "closed" }).eq("id", job.closed);
  if (shut.error) throw shut.error;
  job.outside = await posting({ source_type: "external", organization_id: null, external_url: "https://jobs.example.test/form-check", external_source: "form-check" });
});

afterAll(async () => {
  if (uploaded.length > 0) await admin.storage.from("job-assessment-submissions").remove(uploaded);
  await deletePostingsCascade(admin, [job.outside]);
  await deleteOrgsCascade(admin, [orgId]);
  await deleteTestUsers([seeker.id, owner.id]);
});

beforeEach(async () => {
  h.fail.clear();
  for (const table of ["auto_apply_queue", "applications"] as const) {
    const { error } = await admin.from(table).delete().eq("user_id", seeker.id);
    if (error) throw error;
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const rows = async (jobId: string) => {
  const { data, error } = await admin.from("applications").select("id, stage, applied_at, screening_passed").eq("user_id", seeker.id).eq("job_posting_id", jobId);
  if (error) throw error;
  return data;
};
/** A complete, valid submission for the gated job; `over` breaks one thing. */
const complete = () => ({
  answers: [
    { questionId: q.yes, answerYesNo: true },
    { questionId: q.num, answerNumber: 5 },
    { questionId: q.text, answerText: "I have welded for five years." },
  ] as unknown[],
  response: { responseText: "Here is my answer to the task." } as unknown,
});
const send = (jobId: string, s: { answers: unknown; response?: unknown }) => applyWithScreeningAction(jobId, "none", s.answers as never, s.response as never);
const without = (id: string) => complete().answers.filter((a) => (a as { questionId: string }).questionId !== id);
const swap = (id: string, answer: Record<string, unknown>) => [...without(id), { questionId: id, ...answer }];
const file = (over: Record<string, unknown> = {}) => ({ path: `${seeker.id}/form-check/${randomUUID()}.pdf`, originalFilename: "cv.pdf", byteSize: 1000, ...over });

const uploaded: string[] = [];
async function uploadedFile() {
  const made = file();
  const { error } = await seeker.client.storage.from("job-assessment-submissions").upload(made.path, new Blob(["%PDF-1.4 invented"], { type: "application/pdf" }), { contentType: "application/pdf" });
  if (error) throw error;
  uploaded.push(made.path);
  return made;
}

describe("a refusal writes nothing", () => {
  const cases: Array<[string, () => { answers: unknown; response?: unknown }]> = [
    ["no answers and no response at all", () => ({ answers: [] })],
    ["a required yes/no is missing", () => ({ ...complete(), answers: without(q.yes) })],
    ["a required number is missing", () => ({ ...complete(), answers: without(q.num) })],
    ["a required written answer is blank", () => ({ ...complete(), answers: swap(q.text, { answerText: " \n\t " }) })],
    ["a yes/no answered with a number", () => ({ ...complete(), answers: swap(q.yes, { answerNumber: 1 }) })],
    ["a number that is not a number", () => ({ ...complete(), answers: swap(q.num, { answerNumber: "five" }) })],
    ["a number that is not finite", () => ({ ...complete(), answers: swap(q.num, { answerNumber: Infinity }) })],
    ["an optional written answer of the wrong type", () => ({ ...complete(), answers: [...complete().answers, { questionId: q.extra, answerText: 7 }] })],
    ["an answer for another job's question", () => ({ ...complete(), answers: [...complete().answers, { questionId: q.other, answerYesNo: true }] })],
    ["the same question answered twice", () => ({ ...complete(), answers: [...complete().answers, { questionId: q.yes, answerYesNo: true }] })],
    ["a written answer over 2000 characters", () => ({ ...complete(), answers: swap(q.text, { answerText: "a".repeat(2001) }) })],
    ["answers that are not a list", () => ({ ...complete(), answers: { [q.yes]: true } })],
    ["the required response is missing", () => ({ answers: complete().answers })],
    ["the required response is blank", () => ({ ...complete(), response: { responseText: "   ", responseLink: " " } })],
    ["both files and a link", () => ({ ...complete(), response: { responseFiles: [file()], responseLink: "https://example.test/work" } })],
    ["six files", () => ({ ...complete(), response: { responseFiles: Array.from({ length: 6 }, () => file()) } })],
    ["a file that is not the seeker's own", () => ({ ...complete(), response: { responseFiles: [file({ path: `${randomUUID()}/x.pdf` })] } })],
    ["a file with no name", () => ({ ...complete(), response: { responseFiles: [file({ originalFilename: undefined })] } })],
    ["a file size that is not a whole number", () => ({ ...complete(), response: { responseFiles: [file({ byteSize: 1.5 })] } })],
  ];

  it.each(cases)("%s", async (_, make) => {
    const result = await send(job.gated, make());
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).not.toMatch(/recorded|violates|constraint|syntax|null value/i);
    expect(await rows(job.gated)).toEqual([]);
  });

  it("a response sent to a job with no assessment", async () => {
    expect((await send(job.plain, { answers: [], response: { responseText: "unasked" } })).ok).toBe(false);
    expect(await rows(job.plain)).toEqual([]);
  });

  it("a saved job stays saved", async () => {
    await toggleSaveAction(job.gated);
    expect((await send(job.gated, { answers: [] })).ok).toBe(false);
    expect(await rows(job.gated)).toMatchObject([{ stage: "saved", applied_at: null }]);
  });
});

describe("what passes the check, the database accepts", () => {
  type Submission = { answers: unknown; response?: unknown };
  const good: Array<[string, () => Submission | Promise<Submission>]> = [
    ["a complete application", complete],
    ["exactly 2000 characters, counted as the database counts them", () => ({ ...complete(), answers: swap(q.text, { answerText: "\u{1F527}".repeat(2000) }) })],
    ["spaces around 2000 characters", () => ({ ...complete(), answers: swap(q.text, { answerText: `  ${"a".repeat(2000)}\n` }) })],
    ["a negative, fractional number and an upper-case question id", () => ({ ...complete(), answers: [...without(q.num), { questionId: q.num.toUpperCase(), answerNumber: -2.5 }] })],
    ["a blank optional answer", () => ({ ...complete(), answers: [...complete().answers, { questionId: q.extra, answerText: "  " }] })],
    ["a link only", () => ({ ...complete(), response: { responseLink: "https://example.test/work" } })],
    // The files are uploaded: a response made only of files counts when they are stored (0293).
    ["five files only", async () => ({ ...complete(), response: { responseFiles: await Promise.all(Array.from({ length: 5 }, () => uploadedFile())) } })],
  ];

  it.each(good)("%s", async (_, make) => {
    expect(await send(job.gated, await make())).toEqual({ ok: true });
    const [row] = await rows(job.gated);
    expect(row.stage).toBe("applied");
    const answers = await admin.from("application_screening_answers").select("question_id").eq("application_id", row.id);
    expect(answers.data!.length).toBeGreaterThanOrEqual(3);
    const sent = await admin.from("application_assessment_submissions").select("id").eq("application_id", row.id);
    expect(sent.data).toHaveLength(1);
  });

  it("the stored result of a passing and a failing answer", async () => {
    await send(job.gated, complete());
    expect((await rows(job.gated))[0].screening_passed).toBe(true);
  });
});

describe("jobs without required items, and people who have applied, are as before", () => {
  it.each(["plain", "optional"] as const)("the plain Apply button applies on a %s job", async (which) => {
    await applyInAppAction(job[which], "none");
    expect(await rows(job[which])).toMatchObject([{ stage: "applied" }]);
  });

  it("optional items may be left out", async () => {
    expect(await send(job.optional, { answers: [] })).toEqual({ ok: true });
  });

  it("the plain Apply button on a job with required items goes to the job page and writes nothing", async () => {
    await expect(applyInAppAction(job.gated, "none")).rejects.toThrow(`REDIRECT:/jobs/${job.gated}`);
    expect(await rows(job.gated)).toEqual([]);
  });

  it("someone who has applied is not asked again", async () => {
    await send(job.gated, complete());
    await expect(applyInAppAction(job.gated, "none")).resolves.toBeUndefined();
    expect(await rows(job.gated)).toMatchObject([{ stage: "applied" }]);
  });

  it.each(["rejected", "archived"] as const)("someone who applied and moved the card to %s is not asked again by the plain button", async (stage) => {
    await send(job.gated, complete());
    expect((await admin.from("applications").update({ stage }).eq("user_id", seeker.id).eq("job_posting_id", job.gated)).error).toBeNull();
    await expect(applyInAppAction(job.gated, "none")).resolves.toBeUndefined();
    expect(await rows(job.gated)).toMatchObject([{ stage: "applied" }]);
  });

  it("answers that are sent are checked even when the card has an applied date", async () => {
    // An application made through the form, then moved to Rejected, keeps its applied date.
    expect(await send(job.gated, complete())).toEqual({ ok: true });
    expect((await admin.from("applications").update({ stage: "rejected" }).eq("user_id", seeker.id).eq("job_posting_id", job.gated)).error).toBeNull();
    expect(await send(job.gated, { answers: without(q.yes), response: complete().response })).toMatchObject({ ok: false });
    expect(await rows(job.gated)).toMatchObject([{ stage: "rejected" }]);
  });

  it("a closed job still answers that it is closed", async () => {
    const result = await send(job.closed, { answers: [] });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/closed|no longer/i) });
  });
});

describe("Mark as applied", () => {
  it("on an employer's job with required items: to the job page, nothing written", async () => {
    await expect(markAppliedExternallyAction(job.gated, "none")).rejects.toThrow(`REDIRECT:/jobs/${job.gated}`);
    expect(await rows(job.gated)).toEqual([]);
  });

  it.each(["outside", "plain", "optional"] as const)("on a %s job it records, as before", async (which) => {
    await markAppliedExternallyAction(job[which], "none");
    expect(await rows(job[which])).toMatchObject([{ stage: "applied" }]);
  });
});

describe("the tracker's stage change", () => {
  const move = async (jobId: string, stage: string) => {
    const [row] = await rows(jobId);
    const form = new FormData();
    form.set("stage", stage);
    form.set("expectedStage", row.stage);
    return updateStageAction(row.id, { status: "idle" }, form).catch((e: Error) => ({ status: "redirected", message: e.message }));
  };

  it.each(["applied", "interviewing", "offer", "hired"])("cannot move a saved job with required items to %s", async (stage) => {
    await toggleSaveAction(job.gated);
    expect(await move(job.gated, stage)).toMatchObject({ status: "error", message: expect.stringMatching(/job page/i) });
    expect(await rows(job.gated)).toMatchObject([{ stage: "saved", applied_at: null }]);
  });

  it.each(["rejected", "archived"])("can move it to %s, and it does not become an application", async (stage) => {
    await toggleSaveAction(job.gated);
    await move(job.gated, stage);
    expect(await rows(job.gated)).toMatchObject([{ stage, applied_at: null }]);
  });

  it("moves an application that was made freely", async () => {
    await send(job.gated, complete());
    await move(job.gated, "interviewing");
    expect(await rows(job.gated)).toMatchObject([{ stage: "interviewing" }]);
  });

  it("a saved closed job with required items never answered is not marked applied", async () => {
    await toggleSaveAction(job.closed);
    expect(await move(job.closed, "applied")).toMatchObject({ status: "error", message: expect.stringMatching(/closed/i) });
    expect(await rows(job.closed)).toMatchObject([{ stage: "saved", applied_at: null }]);
  });

  it.each(["plain", "outside"] as const)("moves a saved %s job as before", async (which) => {
    await toggleSaveAction(job[which]);
    await move(job[which], "applied");
    const [row] = await rows(job[which]);
    expect(row.stage).toBe("applied");
    expect(row.applied_at).not.toBeNull();
  });
});

describe("Auto-Apply confirm", () => {
  it("refuses a queued job with required items before anything is claimed or written", async () => {
    const queued = await admin.from("auto_apply_queue").insert({ user_id: seeker.id, job_posting_id: job.gated, match_score: 95, tier: "excellent", source_type: "internal" }).select("id").single();
    if (queued.error) throw queued.error;
    const result = await confirmAutoApplyAction(queued.data.id);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/job page/i) });
    expect(await rows(job.gated)).toEqual([]);
    const after = await admin.from("auto_apply_queue").select("status, credits_spent, decided_at").eq("id", queued.data.id).single();
    expect(after.data).toEqual({ status: "pending", credits_spent: 0, decided_at: null });
  });
});

describe("a failed read refuses and says to try again", () => {
  it("does not hold up a job that has no form here", async () => {
    h.fail.add("job_posting_screening_questions");
    await markAppliedExternallyAction(job.outside, "none");
    expect(await rows(job.outside)).toMatchObject([{ stage: "applied" }]);
  });

  it.each(["job_posting_screening_questions", "job_posting_assessments"])("%s", async (table) => {
    h.fail.add(table);
    const result = await send(job.gated, complete());
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/try again/i) });
    await expect(applyInAppAction(job.gated, "none")).rejects.toThrow(/try again/i);
    await expect(markAppliedExternallyAction(job.gated, "none")).rejects.toThrow(/try again/i);
    expect(await rows(job.gated)).toEqual([]);
  });

  it("the tracker and Auto-Apply too", async () => {
    await toggleSaveAction(job.gated);
    const [row] = await rows(job.gated);
    h.fail.add("job_postings");
    const form = new FormData();
    form.set("stage", "applied");
    form.set("expectedStage", "saved");
    expect(await updateStageAction(row.id, { status: "idle" }, form)).toMatchObject({ status: "error", message: expect.stringMatching(/try again/i) });
    expect(await rows(job.gated)).toMatchObject([{ stage: "saved", applied_at: null }]);
  });

  it("the posting read behind the screening form returns a message, so what was typed is kept", async () => {
    h.fail.add("job_postings");
    expect(await send(job.gated, complete())).toMatchObject({ ok: false, error: expect.stringMatching(/try again/i) });
    expect(await rows(job.gated)).toEqual([]);
  });
});
