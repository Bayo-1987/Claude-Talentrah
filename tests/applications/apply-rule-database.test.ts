/**
 * 0293's rule, against the local database with signed-in clients: an application to an employer's job with required items is
 * marked applied only with those items stored. "Shown" is read from the employer's own applicant list, signed in as a member.
 * Also Auto-Apply when the database declines its write. Rows are invented.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers } from "../support/auth";
import { deleteOrgsCascade } from "../support/delete-orgs";
import { AUTO_APPLY_FREE_PER_WEEK } from "@/lib/auto-apply/config";

const h = vi.hoisted(() => ({ userId: "", client: null as unknown, formUnread: false }));

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), requireUserId: async () => h.userId }));
/** `h.formUnread` stands for a form read taken just before the employer added the job's questions. */
vi.mock("@/lib/applications/application-form", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/applications/application-form")>();
  return {
    ...real,
    readApplicationForm: async (...args: Parameters<typeof real.readApplicationForm>) =>
      h.formUnread ? { inApp: true, accepting: true, questions: [], assessment: null } : real.readApplicationForm(...args),
  };
});

import { confirmAutoApplyAction } from "@/lib/auto-apply/actions";

type User = Awaited<ReturnType<typeof createAuthedTestUser>>;
let seeker: User;
let other: User;
let owner: User;
let orgId: string;
const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const job = {} as Record<"questions" | "task" | "plain" | "closed" | "email", string>;
const q = {} as Record<"yes" | "num" | "text", string>;
const bucket = "job-assessment-submissions";

async function posting(over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, title: "Rule check role", company_name: "Fixture Co", description: "Invented.", dedup_fingerprint: randomUUID(), status: "open", posted_at: OLD, ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function question(jobId: string, over: Record<string, unknown>): Promise<string> {
  const { data, error } = await admin
    .from("job_posting_screening_questions")
    .insert({ job_posting_id: jobId, question_text: "Invented question", question_type: "yes_no", expected_yes_no: true, required: true, ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function threeQuestions(jobId: string) {
  return {
    yes: await question(jobId, { sort_order: 0 }),
    num: await question(jobId, { question_type: "min_number", expected_yes_no: null, min_value: 3, sort_order: 1 }),
    text: await question(jobId, { question_type: "free_text", expected_yes_no: null, sort_order: 2 }),
  };
}

beforeAll(async () => {
  [seeker, other, owner] = await Promise.all([createAuthedTestUser("apply-rule-seeker"), createAuthedTestUser("apply-rule-other"), createAuthedTestUser("apply-rule-owner")]);
  h.userId = seeker.id;
  h.client = seeker.client;
  const org = await admin.from("organizations").insert({ name: `Rule-Check Org ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true }).select("id").single();
  if (org.error) throw org.error;
  orgId = org.data.id;
  const member = await admin.from("organization_members").upsert({ organization_id: orgId, user_id: owner.id, role: "owner" } as never);
  if (member.error) throw member.error;

  job.questions = await posting();
  Object.assign(q, await threeQuestions(job.questions));
  job.task = await posting();
  const task = await admin.from("job_posting_assessments").insert({ job_posting_id: job.task, organization_id: orgId, title: "Invented task", instructions: "Do it.", required: true });
  if (task.error) throw task.error;
  job.plain = await posting();
  job.closed = await posting();
  await threeQuestions(job.closed);
  const shut = await admin.from("job_postings").update({ status: "closed" }).eq("id", job.closed);
  if (shut.error) throw shut.error;
  // An invented address on a reserved domain, put together here.
  job.email = await posting({ apply_email: ["hiring", "rule-check.example.test"].join("@") });
  await question(job.email, {});
});

afterAll(async () => {
  if (uploadedPaths.length > 0) await admin.storage.from(bucket).remove(uploadedPaths);
  await deleteOrgsCascade(admin, [orgId]);
  await deleteTestUsers([seeker.id, other.id, owner.id]);
});

beforeEach(async () => {
  h.formUnread = false;
  for (const table of ["auto_apply_queue", "applications"] as const) {
    const { error } = await admin.from(table).delete().in("user_id", [seeker.id, other.id]);
    if (error) throw error;
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const me = () => seeker.client;
const now = () => new Date().toISOString();
const appliedRow = (jobId: string | null, over: Record<string, unknown> = {}) =>
  ({ user_id: seeker.id, job_posting_id: jobId, stage: "applied", source: "manual", applied_at: now(), ...(jobId === null ? { manual_job_snapshot: { companyName: "Invented", title: "Invented" } } : {}), ...over }) as never;
const savedRow = (jobId: string) => appliedRow(jobId, { stage: "saved", applied_at: null });
const insert = (row: never) => me().from("applications").insert(row).select("id");
const update = (id: string, change: Record<string, unknown>) => me().from("applications").update(change as never).eq("id", id).select("id");
const markApplied = (id: string) => update(id, { stage: "applied", applied_at: now() });
async function card(jobId: string | null, row: never = savedRow(jobId!)): Promise<string> {
  const { data, error } = await me().from("applications").insert(row).select("id").single();
  if (error) throw error;
  return data.id;
}
const goodAnswers = () => [
  { question_id: q.yes, answer_yes_no: true },
  { question_id: q.num, answer_number: 5 },
  { question_id: q.text, answer_text: "Five years." },
];
const submit = (id: string, answers: unknown, client = me()) => client.rpc("submit_screening_answers", { p_application_id: id, p_answers: answers as never });
const respond = (id: string, text: string | null, files: unknown = []) =>
  me().rpc("submit_assessment_response", { p_application_id: id, p_response_text: text as never, p_response_files: files as never, p_response_link: null as never });
const uploadedPaths: string[] = [];
async function uploaded(): Promise<{ path: string; originalFilename: string; byteSize: number }> {
  const path = `${seeker.id}/${job.task}/${randomUUID()}.pdf`;
  const { error } = await me().storage.from(bucket).upload(path, new Blob(["%PDF-1.4 invented"], { type: "application/pdf" }), { contentType: "application/pdf" });
  if (error) throw error;
  uploadedPaths.push(path);
  return { path, originalFilename: "work.pdf", byteSize: 17 };
}
/** A complete application, made the way the app makes one. */
async function complete(jobId: string): Promise<string> {
  const id = await card(jobId);
  const sent = jobId === job.task ? await respond(id, "Done.") : await submit(id, goodAnswers());
  expect(sent.error).toBeNull();
  expect((await markApplied(id)).error).toBeNull();
  return id;
}
async function shown(jobId: string, applicationId: string): Promise<boolean> {
  const { data, error } = await owner.client.rpc("employer_job_applicants", { p_job_posting_id: jobId });
  if (error) throw error;
  return (data ?? []).some((row) => row.application_id === applicationId);
}
/** No record of this person is applied on the job: nothing with a date or an applied stage, and nothing in the employer's list. */
async function expectNotApplied(jobId: string) {
  const { data, error } = await admin.from("applications").select("id, stage, applied_at").eq("user_id", seeker.id).eq("job_posting_id", jobId);
  if (error) throw error;
  for (const row of data) {
    expect(row.applied_at).toBeNull();
    expect(["saved", "rejected", "archived"]).toContain(row.stage);
    expect(await shown(jobId, row.id)).toBe(false);
  }
}
const declined = (result: { error: { code?: string } | null }) => expect(result.error?.code).toBe("AF001");

describe("without the required items, a record is not marked applied", () => {
  const cases: Array<[string, () => string, () => Promise<{ error: { code?: string } | null }>]> = [
    ["on insert, questions", () => job.questions, async () => insert(appliedRow(job.questions))],
    ["on insert, assessment", () => job.task, async () => insert(appliedRow(job.task))],
    ["on insert of the applied stage with no date", () => job.questions, async () => insert(appliedRow(job.questions, { applied_at: null }))],
    ["on insert of a date with the Saved stage", () => job.questions, async () => insert(appliedRow(job.questions, { stage: "saved" }))],
    ["on insert of a later stage", () => job.questions, async () => insert(appliedRow(job.questions, { stage: "interviewing" }))],
    ["on an update of the date", () => job.questions, async () => update(await card(job.questions), { applied_at: now() })],
    ["on an update of the stage", () => job.questions, async () => update(await card(job.questions), { stage: "applied" })],
    ["on an update to a later stage", () => job.questions, async () => update(await card(job.questions), { stage: "offer", applied_at: now() })],
    ["on a record moved from a job without a form", () => job.questions, async () => update(await card(job.plain, appliedRow(job.plain)), { job_posting_id: job.questions })],
    ["on a by-hand record moved onto the job", () => job.questions, async () => update(await card(null, appliedRow(null)), { job_posting_id: job.questions })],
    ["on a complete application moved to another job", () => job.task, async () => update(await complete(job.questions), { job_posting_id: job.task })],
    ["on an upsert over a Saved card", () => job.questions, async () => (await card(job.questions), me().from("applications").upsert(appliedRow(job.questions), { onConflict: "user_id,job_posting_id" }).select("id"))],
    ["on an upsert with no card yet", () => job.questions, async () => me().from("applications").upsert(appliedRow(job.questions), { onConflict: "user_id,job_posting_id" }).select("id")],
    [
      "on a new record after a complete one was deleted",
      () => job.questions,
      async () => {
        const id = await complete(job.questions);
        expect((await me().from("applications").delete().eq("id", id).select("id")).error).toBeNull();
        return insert(appliedRow(job.questions));
      },
    ],
    ["on a closed job", () => job.closed, async () => insert(appliedRow(job.closed))],
    [
      "after an empty set of answers",
      () => job.questions,
      async () => {
        const id = await card(job.questions);
        expect((await submit(id, [])).error).toBeNull();
        return markApplied(id);
      },
    ],
    [
      "after a blank assessment response",
      () => job.task,
      async () => {
        const id = await card(job.task);
        expect((await respond(id, "   ")).error).toBeNull();
        return markApplied(id);
      },
    ],
    [
      "after a response naming a file that is not stored",
      () => job.task,
      async () => {
        const id = await card(job.task);
        expect((await respond(id, null, [{ path: `${seeker.id}/none/${randomUUID()}.pdf`, originalFilename: "cv.pdf", byteSize: 10 }])).error).toBeNull();
        return markApplied(id);
      },
    ],
  ];

  it.each(cases)("%s", async (_, target, write) => {
    declined(await write());
    await expectNotApplied(target());
  });

  it("answer entries with no value are not stored, and the card is not marked applied", async () => {
    const id = await card(job.questions);
    expect((await submit(id, [{ question_id: q.yes }, { question_id: q.num }, { question_id: q.text, answer_text: "x" }])).error).not.toBeNull();
    declined(await markApplied(id));
    await expectNotApplied(job.questions);
  });

  it("a card cannot be handed to another account", async () => {
    const id = await card(job.questions);
    expect((await update(id, { user_id: other.id, stage: "applied", applied_at: now() })).error).not.toBeNull();
    await expectNotApplied(job.questions);
  });
});

describe("what is stored for an application stays stored", () => {
  const answersOf = async (id: string) => (await admin.from("application_screening_answers").select("question_id, passed, answer_text").eq("application_id", id).order("question_id")).data;
  const responseOf = async (id: string) => (await admin.from("application_assessment_submissions").select("response_text").eq("application_id", id)).data;

  it("an answer row is written only by the database function", async () => {
    const id = await card(job.questions);
    const written = await me().from("application_screening_answers").insert({ application_id: id, question_id: q.yes, answer_yes_no: true, passed: true } as never).select("id");
    expect(written.error).not.toBeNull();
    expect(await answersOf(id)).toEqual([]);
  });

  it.each(["update", "delete"] as const)("an applicant cannot %s stored answers", async (what) => {
    const id = await complete(job.questions);
    const before = await answersOf(id);
    const table = me().from("application_screening_answers");
    await (what === "update" ? table.update({ answer_text: "" } as never) : table.delete()).eq("application_id", id);
    expect(await answersOf(id)).toEqual(before);
  });

  it.each(["update", "delete"] as const)("an applicant cannot %s a stored assessment response", async (what) => {
    const id = await complete(job.task);
    const table = me().from("application_assessment_submissions");
    await (what === "update" ? table.update({ response_text: "" } as never) : table.delete()).eq("application_id", id);
    expect(await responseOf(id)).toEqual([{ response_text: "Done." }]);
  });

  it("answers are submitted once", async () => {
    const id = await complete(job.questions);
    expect((await submit(id, goodAnswers())).error).not.toBeNull();
    expect(await answersOf(id)).toHaveLength(3);
  });

  it("answers are submitted only by the card's owner", async () => {
    const id = await card(job.questions);
    expect((await submit(id, goodAnswers(), other.client)).error).not.toBeNull();
    expect(await answersOf(id)).toEqual([]);
  });

  it("an uploaded response file stays", async () => {
    const id = await card(job.task);
    const file = await uploaded();
    expect((await respond(id, null, [file])).error).toBeNull();
    expect((await markApplied(id)).error).toBeNull();
    await me().storage.from(bucket).remove([file.path]);
    expect((await admin.storage.from(bucket).download(file.path)).error).toBeNull();
  });
});

describe("what was valid before still is", () => {
  it.each([
    ["answers", () => job.questions, async (id: string) => submit(id, goodAnswers())],
    ["a text response", () => job.task, async (id: string) => respond(id, "Done.")],
    ["an uploaded file", () => job.task, async (id: string) => respond(id, null, [await uploaded()])],
  ] as const)("Saved, then %s, then applied: shown to the employer with one notice", async (_, target, store) => {
    const id = await card(target());
    expect((await store(id)).error).toBeNull();
    expect((await markApplied(id)).error).toBeNull();
    expect(await shown(target(), id)).toBe(true);
    expect((await admin.from("employer_applicant_notifications").select("id").eq("application_id", id)).data).toHaveLength(1);
  });

  it("a job without a form", async () => {
    expect((await insert(appliedRow(job.plain))).error).toBeNull();
  });
  it("saving a job with required items", async () => {
    expect((await insert(savedRow(job.questions))).error).toBeNull();
  });
  it("a by-hand entry marked applied", async () => {
    expect((await insert(appliedRow(null))).error).toBeNull();
  });
  it("Saved to Rejected with no date", async () => {
    expect((await update(await card(job.questions), { stage: "rejected" })).error).toBeNull();
  });
  it("a job that takes applications by email", async () => {
    expect((await insert(appliedRow(job.email))).error).toBeNull();
  });
  it("an upsert over a complete application", async () => {
    await complete(job.questions);
    expect((await me().from("applications").upsert(appliedRow(job.questions), { onConflict: "user_id,job_posting_id" }).select("id")).error).toBeNull();
  });

  it("an existing application moves through its stages after the employer adds a question", async () => {
    const id = await complete(job.questions);
    const added = await question(job.questions, { sort_order: 9 });
    try {
      for (const stage of ["interviewing", "offer"]) expect((await update(id, { stage })).error).toBeNull();
      expect((await update(id, { notes: "Call on Tuesday." })).error).toBeNull();
    } finally {
      await admin.from("job_posting_screening_questions").delete().eq("id", added);
    }
  });
});

describe("the helpers are the database's own", () => {
  it.each([
    ["a signed-in user", () => seeker.client],
    ["another account", () => other.client],
  ])("%s cannot call the check", async (_, client) => {
    const { error } = await client().rpc("application_form_missing" as never, { p_user: seeker.id, p_job: job.questions } as never);
    expect((error as { code?: string } | null)?.code).toBe("42501");
  });
});

describe("Auto-Apply, when the job gains a required item between its check and its write", () => {
  it("gives the claim and the charge back, and writes no application", async () => {
    const must = <T>(r: { data: T; error: { message: string } | null }): T => {
      if (r.error) throw new Error(r.error.message);
      return r.data;
    };
    // The week's free submissions are used up, so this one is charged.
    for (let n = 0; n < AUTO_APPLY_FREE_PER_WEEK; n++) {
      const used = await posting();
      must(await admin.from("auto_apply_queue").insert({ user_id: seeker.id, job_posting_id: used, match_score: 95, tier: "excellent", source_type: "internal", status: "submitted", decided_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }));
    }
    must(await admin.from("profiles").update({ credits_balance: 40 }).eq("id", seeker.id));
    must(await admin.from("match_scores").upsert({ user_id: seeker.id, job_posting_id: job.questions, score: 95, tier: "excellent", explanation: { matchedSkills: ["a", "b", "c"], missingSkills: [] } } as never, { onConflict: "user_id,job_posting_id" }));
    const queued = must(await admin.from("auto_apply_queue").insert({ user_id: seeker.id, job_posting_id: job.questions, match_score: 95, tier: "excellent", source_type: "internal" }).select("id").single());

    h.formUnread = true;
    const result = await confirmAutoApplyAction(queued!.id);

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/questions to answer/i) });
    await expectNotApplied(job.questions);
    expect((await admin.from("auto_apply_queue").select("status, credits_spent, decided_at").eq("id", queued!.id).single()).data).toEqual({ status: "pending", credits_spent: 0, decided_at: null });
    expect((await admin.from("profiles").select("credits_balance").eq("id", seeker.id).single()).data!.credits_balance).toBe(40);
    const ledger = (await admin.from("credit_ledger").select("delta").eq("user_id", seeker.id).eq("related_entity_id", queued!.id)).data ?? [];
    expect(ledger.length).toBe(2);
    expect(ledger.reduce((sum, row) => sum + row.delta, 0)).toBe(0);
  });
});
