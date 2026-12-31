/**
 * The order of an apply on a job with required items, against the local database with the real actions: the card is Saved
 * while the form is being stored and is marked applied only afterwards. A step that fails leaves it Saved and trying again finishes it.
 * Also the tracker's rule for closed and removed jobs. Only Next's request helpers and the side effects are stubbed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers } from "../support/auth";
import { deleteOrgsCascade } from "../support/delete-orgs";

const h = vi.hoisted(() => ({
  client: null as unknown,
  userId: "",
  /** Returns an answer to give instead of calling the database function, or undefined to call it. */
  rpcFails: null as null | ((name: string) => unknown),
  beforeRpc: null as null | ((name: string) => Promise<void>),
  afterRpc: null as null | ((name: string) => Promise<void>),
  failMark: false,
  afters: [] as Array<() => unknown>,
  notified: [] as string[],
}));

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => void h.afters.push(fn) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const client = h.client as Record<string | symbol, unknown> & { from: (t: string) => object; rpc: (n: string, a: unknown) => PromiseLike<unknown> };
    return new Proxy(client, {
      get: (t, p) => {
        if (p === "rpc")
          return async (name: string, args: unknown) => {
            await h.beforeRpc?.(name);
            const instead = h.rpcFails?.(name);
            if (instead) return instead;
            const answer = await t.rpc(name, args);
            await h.afterRpc?.(name);
            return answer;
          };
        if (p === "from")
          return (table: string) => {
            const real = t.from(table) as Record<string | symbol, unknown>;
            if (table !== "applications" || !h.failMark) return real;
            return new Proxy(real, {
              get: (r, key) => {
                if (key !== "update") return (r[key] as (...a: unknown[]) => unknown).bind(r);
                const failed = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
                const chain: unknown = new Proxy({}, { get: (_x, k) => (k === "then" ? (done: (v: unknown) => unknown) => done(failed) : () => chain) });
                return () => chain;
              },
            });
          };
        const v = Reflect.get(t, p);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  },
}));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), requireUserId: async () => h.userId }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/analytics/posthog")>()), captureEvent: () => {} }));
vi.mock("@/lib/jobs/country-events", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/jobs/country-events")>()), logCountryDefaultEvent: async () => {} }));
vi.mock("@/lib/employer/new-applicants/instant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/employer/new-applicants/instant")>()),
  notifyFirstApplicant: async (id: string) => void h.notified.push(id),
}));
vi.mock("@/lib/notifications/new-applicant/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/new-applicant/notify")>()),
  notifyNewApplicant: async () => {},
}));

import { applyWithScreeningAction } from "@/lib/applications/actions";
import { updateStageAction } from "@/lib/applications/tracker-actions";

type Seeker = Awaited<ReturnType<typeof createAuthedTestUser>>;
let seeker: Seeker;
let owner: Seeker;
let orgId: string;
const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
let jobId = "";
const q = {} as Record<"yes" | "text", string>;

async function posting(): Promise<string> {
  const { data, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, title: "Order check role", company_name: "Fixture Co", description: "Invented.", dedup_fingerprint: randomUUID(), status: "open", posted_at: OLD } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function question(job: string, over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("job_posting_screening_questions")
    .insert({ job_posting_id: job, question_text: "Invented question", question_type: "yes_no", expected_yes_no: true, required: true, ...over } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function setStatus(job: string, status: "closed" | "removed") {
  const { error } = await admin.from("job_postings").update({ status }).eq("id", job);
  if (error) throw error;
}

beforeAll(async () => {
  [seeker, owner] = await Promise.all([createAuthedTestUser("apply-order-seeker"), createAuthedTestUser("apply-order-owner")]);
  h.client = seeker.client;
  h.userId = seeker.id;
  const org = await admin.from("organizations").insert({ name: `Order-Check Org ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true }).select("id").single();
  if (org.error) throw org.error;
  orgId = org.data.id;
});

afterAll(async () => {
  await deleteOrgsCascade(admin, [orgId]);
  await deleteTestUsers([seeker.id, owner.id]);
});

/** A fresh job for each test: two required questions and a required assessment. */
beforeEach(async () => {
  Object.assign(h, { rpcFails: null, beforeRpc: null, afterRpc: null, failMark: false, afters: [], notified: [] });
  const cleared = await admin.from("applications").delete().eq("user_id", seeker.id);
  if (cleared.error) throw cleared.error;
  jobId = await posting();
  q.yes = await question(jobId, { sort_order: 0 });
  q.text = await question(jobId, { question_type: "free_text", expected_yes_no: null, sort_order: 1 });
  const task = await admin.from("job_posting_assessments").insert({ job_posting_id: jobId, organization_id: orgId, title: "Invented task", instructions: "Do the thing.", required: true });
  if (task.error) throw task.error;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const answers = (extra: Array<{ questionId: string; answerYesNo?: boolean; answerText?: string }> = [], text = "Five years.") => [
  { questionId: q.yes, answerYesNo: true },
  { questionId: q.text, answerText: text },
  ...extra,
];
const send = (given = answers(), response = "Here is my answer to the task.") => applyWithScreeningAction(jobId, "none", given, { responseText: response });
const card = async () => {
  const { data, error } = await admin.from("applications").select("id, stage, applied_at, notes, created_at").eq("user_id", seeker.id).eq("job_posting_id", jobId);
  if (error) throw error;
  return data;
};
const storedAnswers = async (applicationId: string) => {
  const { data, error } = await admin.from("application_screening_answers").select("question_id, answer_text").eq("application_id", applicationId);
  if (error) throw error;
  return data;
};
const storedResponse = async (applicationId: string) => {
  const { data, error } = await admin.from("application_assessment_submissions").select("response_text").eq("application_id", applicationId);
  if (error) throw error;
  return data;
};
const runAfters = async () => {
  for (const fn of h.afters.splice(0)) await fn();
};
const refusal = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
const move = async (stage: string) => {
  const [row] = await card();
  const form = new FormData();
  form.set("stage", stage);
  form.set("expectedStage", row.stage);
  return updateStageAction(row.id, { status: "idle" }, form).catch((e: Error) => ({ status: "redirected", message: e.message }));
};
const saveCard = async (notes: string | null = null) => {
  const { error } = await seeker.client.from("applications").insert({ user_id: seeker.id, job_posting_id: jobId, stage: "saved", source: "manual", notes });
  if (error) throw error;
};

describe("applying to a job with a form", () => {
  it("the card is Saved, with no applied date, while the form is being stored", async () => {
    const seen: unknown[] = [];
    h.beforeRpc = async () => void seen.push((await card()).map(({ stage, applied_at }) => ({ stage, applied_at })));
    expect(await send()).toEqual({ ok: true });
    expect(seen).toEqual([[{ stage: "saved", applied_at: null }], [{ stage: "saved", applied_at: null }]]);
    expect(await card()).toMatchObject([{ stage: "applied", applied_at: expect.any(String) }]);
  });

  it("answers that cannot be stored leave it Saved, and trying again finishes it", async () => {
    h.rpcFails = (name) => (name === "submit_screening_answers" ? refusal : undefined);
    expect(await send()).toMatchObject({ ok: false, error: expect.stringMatching(/answers.*hasn't been sent/i) });
    expect(await card()).toMatchObject([{ stage: "saved", applied_at: null }]);
    h.rpcFails = null;
    expect(await send()).toEqual({ ok: true });
    expect(await card()).toMatchObject([{ stage: "applied" }]);
  });

  it("a response that cannot be stored leaves it Saved; the answers already stored stand", async () => {
    h.rpcFails = (name) => (name === "submit_assessment_response" ? refusal : undefined);
    expect(await send()).toMatchObject({ ok: false, error: expect.stringMatching(/assessment response.*hasn't been sent/i) });
    const [saved] = await card();
    expect(saved).toMatchObject({ stage: "saved", applied_at: null });
    expect(await storedAnswers(saved.id)).toHaveLength(2);
    h.rpcFails = null;
    expect(await send(answers([], "A different answer."))).toEqual({ ok: true });
    expect(await card()).toMatchObject([{ id: saved.id, stage: "applied" }]);
    expect((await storedAnswers(saved.id)).map((a) => a.answer_text).filter(Boolean)).toEqual(["Five years."]);
    expect(await storedResponse(saved.id)).toHaveLength(1);
  });

  it("a failure at the last step leaves it Saved with the form stored, and trying again finishes it", async () => {
    h.failMark = true;
    await expect(send()).rejects.toThrow(/record your application/i);
    const [saved] = await card();
    expect(saved).toMatchObject({ stage: "saved", applied_at: null });
    expect(await storedAnswers(saved.id)).toHaveLength(2);
    h.failMark = false;
    expect(await send()).toEqual({ ok: true });
    expect(await card()).toMatchObject([{ id: saved.id, stage: "applied" }]);
  });

  it("a question added while applying: not marked applied, and the next attempt stores the whole form on the same card, keeping its notes", async () => {
    await saveCard("Ask about the shift pattern.");
    const [before] = await card();
    let added = "";
    h.afterRpc = async (name) => {
      if (name === "submit_assessment_response" && !added) added = await question(jobId, { sort_order: 2 });
    };
    expect(await send()).toMatchObject({ ok: false, error: expect.stringMatching(/questions changed/i) });
    expect(await card()).toMatchObject([{ stage: "saved", applied_at: null }]);
    h.afterRpc = null;
    expect(await send(answers([{ questionId: added, answerYesNo: true }]))).toEqual({ ok: true });
    const [after] = await card();
    expect(after).toMatchObject({ id: before.id, stage: "applied", notes: "Ask about the shift pattern.", created_at: before.created_at });
    expect(await storedAnswers(after.id)).toHaveLength(3);
    expect(await storedResponse(after.id)).toHaveLength(1);
  });

  it("two submissions at once make one application", async () => {
    const results = await Promise.all([send(), send()]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const rows = await card();
    expect(rows).toMatchObject([{ stage: "applied" }]);
    expect(await storedAnswers(rows[0].id)).toHaveLength(2);
    expect(await storedResponse(rows[0].id)).toHaveLength(1);
  });

  it("the employer's notice is raised once, and only when the card is applied", async () => {
    h.rpcFails = (name) => (name === "submit_assessment_response" ? refusal : undefined);
    await send();
    await runAfters();
    const [saved] = await card();
    const queued = () => admin.from("employer_applicant_notifications").select("id").eq("application_id", saved.id);
    expect(h.notified).toEqual([]);
    expect((await queued()).data).toEqual([]);
    h.rpcFails = null;
    await send();
    await runAfters();
    expect(h.notified).toEqual([saved.id]);
    expect((await queued()).data).toHaveLength(1);
  });
});

describe("a job whose form has no required item keeps the older order", () => {
  it("is marked applied first, and a failure to store is reported with the application recorded", async () => {
    jobId = await posting();
    q.yes = await question(jobId, { required: false });
    const seen: unknown[] = [];
    h.beforeRpc = async () => void seen.push((await card()).map(({ stage }) => stage));
    h.rpcFails = (name) => (name === "submit_screening_answers" ? refusal : undefined);
    const result = await applyWithScreeningAction(jobId, "none", [{ questionId: q.yes, answerYesNo: true }]);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/your application was recorded/i) });
    expect(seen).toEqual([["applied"]]);
    expect(await card()).toMatchObject([{ stage: "applied" }]);
  });
});

describe("the tracker on a job that has closed or been removed", () => {
  describe.each(["closed", "removed"] as const)("%s, with required items never answered", (status) => {
    it.each(["applied", "interviewing", "offer", "hired"])("cannot be marked %s", async (stage) => {
      await saveCard();
      await setStatus(jobId, status);
      expect(await move(stage)).toMatchObject({ status: "error", message: expect.stringMatching(/closed.*can't be marked as applied/i) });
      expect(await card()).toMatchObject([{ stage: "saved", applied_at: null }]);
    });

    it.each(["rejected", "archived"])("can still move to %s, with no applied date", async (stage) => {
      await saveCard();
      await setStatus(jobId, status);
      await move(stage);
      expect(await card()).toMatchObject([{ stage, applied_at: null }]);
    });
  });

  it("with the required items already stored, it can be marked applied", async () => {
    h.failMark = true;
    await send().catch(() => null);
    h.failMark = false;
    await setStatus(jobId, "closed");
    await move("applied");
    expect(await card()).toMatchObject([{ stage: "applied", applied_at: expect.any(String) }]);
  });

  it("without required items, it moves as before", async () => {
    jobId = await posting();
    await saveCard();
    await setStatus(jobId, "removed");
    await move("applied");
    expect(await card()).toMatchObject([{ stage: "applied", applied_at: expect.any(String) }]);
  });
});
