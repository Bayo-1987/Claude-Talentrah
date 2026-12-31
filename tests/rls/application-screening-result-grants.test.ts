/**
 * Screening results are written only by the database (migration 0292). Against the real local database: what the API roles
 * may write on public.applications, and that the screening function still records the result.
 */
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/supabase/types";
import { admin, createAuthedTestUser, deleteTestUsers } from "../support/auth";
import { applicationWriteFindings, type GrantRow } from "../support/application-write-grants";
import { deleteOrgsCascade } from "../support/delete-orgs";

type Seeker = Awaited<ReturnType<typeof createAuthedTestUser>>;
let seeker: Seeker;
let owner: Seeker;
let orgId: string;
let jobId: string;
let otherJobId: string;
let questionId: string;

const anon: SupabaseClient<Database> = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

/** Older than the freshness window, so a matching refresh run by another test file never picks these up. */
const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();

async function posting(): Promise<string> {
  const { data, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, title: `Result grant role ${randomUUID().slice(0, 6)}`, company_name: "Fixture Co", description: "Fixture.", dedup_fingerprint: randomUUID(), status: "open", posted_at: OLD } as never)
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

beforeAll(async () => {
  [seeker, owner] = await Promise.all([createAuthedTestUser("result-grant-seeker"), createAuthedTestUser("result-grant-owner")]);
  const org = await admin.from("organizations").insert({ name: `Result grants ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true }).select("id").single();
  if (org.error) throw org.error;
  orgId = org.data.id;
  jobId = await posting();
  otherJobId = await posting();
  const question = await admin
    .from("job_posting_screening_questions")
    .insert({ job_posting_id: jobId, question_text: "Invented question", question_type: "yes_no", expected_yes_no: true, required: true })
    .select("id")
    .single();
  if (question.error) throw question.error;
  questionId = question.data.id;
});

afterAll(async () => {
  await deleteOrgsCascade(admin, [orgId]);
  await deleteTestUsers([seeker.id, owner.id]);
});

let applicationId: string;
beforeEach(async () => {
  const gone = await admin.from("applications").delete().eq("user_id", seeker.id);
  if (gone.error) throw gone.error;
  // A Saved card, as it is while its answers are stored: this job has a required question, so it is not marked applied without them (0293).
  const made = await admin.from("applications").insert({ user_id: seeker.id, job_posting_id: jobId, stage: "saved", source: "internal_apply" }).select("id").single();
  if (made.error) throw made.error;
  applicationId = made.data.id;
});

const stored = async () => {
  const { data, error } = await admin.from("applications").select("job_posting_id, screening_passed").eq("user_id", seeker.id);
  if (error) throw error;
  return data;
};
const UNTOUCHED = () => [{ job_posting_id: jobId, screening_passed: null }];
const fresh = () => ({ user_id: seeker.id, job_posting_id: otherJobId, stage: "saved" as const, source: "manual" as const });

describe("a signed-in user cannot write applications.screening_passed", () => {
  it.each([true, false, null])("not on insert, naming %s", async (value) => {
    const { error } = await seeker.client.from("applications").insert({ ...fresh(), screening_passed: value });
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });

  it.each([true, false, null])("not on update, to %s", async (value) => {
    const { error } = await seeker.client.from("applications").update({ screening_passed: value }).eq("id", applicationId);
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });

  it("not on upsert over an existing row", async () => {
    const { error } = await seeker.client.from("applications").upsert({ ...fresh(), job_posting_id: jobId, screening_passed: true }, { onConflict: "user_id,job_posting_id" });
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });

  it("not on upsert of a new row", async () => {
    const { error } = await seeker.client.from("applications").upsert({ ...fresh(), screening_passed: true }, { onConflict: "user_id,job_posting_id" });
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });

  it("not on a many-row insert where one row names it", async () => {
    const { error } = await seeker.client.from("applications").insert([fresh(), { ...fresh(), job_posting_id: null, manual_job_snapshot: { companyName: "Fixture Co", title: "By hand" }, screening_passed: true }]);
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });

  it("and every other column is written as before", async () => {
    const at = new Date().toISOString();
    // The stage and date are written on a card for a job without a form.
    const other = await seeker.client.from("applications").insert(fresh()).select("id").single();
    expect(other.error).toBeNull();
    const update = await seeker.client.from("applications").update({ stage: "interviewing", notes: "a note", applied_at: at, source: "manual", updated_at: at }).eq("id", other.data!.id);
    expect(update.error).toBeNull();
    const upsert = await seeker.client.from("applications").upsert(fresh(), { onConflict: "user_id,job_posting_id" });
    expect(upsert.error).toBeNull();
    expect((await seeker.client.from("applications").delete().eq("id", applicationId)).error).toBeNull();
  });
});

describe("a signed-out caller cannot write it either", () => {
  it("is refused on insert and on update", async () => {
    expect((await anon.from("applications").insert({ ...fresh(), screening_passed: true })).error?.code).toBe("42501");
    expect((await anon.from("applications").update({ screening_passed: true }).eq("id", applicationId)).error?.code).toBe("42501");
    expect(await stored()).toEqual(UNTOUCHED());
  });
});

describe("the screening function still records the result", () => {
  it.each([
    [true, true],
    [false, false],
  ])("for an answer of %s it stores %s", async (answer, result) => {
    const { error } = await seeker.client.rpc("submit_screening_answers", { p_application_id: applicationId, p_answers: [{ question_id: questionId, answer_yes_no: answer }] });
    expect(error).toBeNull();
    expect((await stored())[0]!.screening_passed).toBe(result);
  });
});

describe("the grants on public.applications", () => {
  async function snapshot(): Promise<GrantRow[]> {
    const { data, error } = await admin.rpc("table_privilege_snapshot");
    if (error) throw error;
    return data ?? [];
  }

  it("are read (the check is not empty)", async () => {
    const rows = await snapshot();
    expect(rows.some((r) => r.source === "table" && r.object_name === "applications" && r.grantee === "authenticated" && r.privilege_type === "SELECT")).toBe(true);
  });

  it("name every column a signed-in user may write, so a column added later must be granted by its own migration", async () => {
    const row = await admin.from("applications").select("*").eq("id", applicationId).single();
    if (row.error) throw row.error;
    const columns = Object.keys(row.data);
    expect(columns).toContain("screening_passed");
    expect(
      applicationWriteFindings(columns, await snapshot()),
      "a missing column needs `grant insert (<col>), update (<col>) on public.applications to authenticated` in the migration that adds it",
    ).toEqual({ tableWide: [], tooMuch: [], missing: [] });
  });
});
