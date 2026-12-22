/**
 * MATCH-SCORES-FLOOR-1, plan (b) item 7 and the Reviewer's A2: the stamps the scored-through marker is compared against (0287), and who may touch
 * the marker table.
 *
 *   A2  a stamp moves ONLY on a real change to an input column (IS DISTINCT FROM). An update that touches only `last_checked_at`, or any other
 *       non-input column, resets nothing; the reset is a timestamp comparison, never a mass update of per-user rows.
 *
 * Real database: the stamps are triggers, so the only honest test is to write rows and read them back.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { admin, createAuthedTestUser, createTestUser, deleteTestUsers } from "../support/auth";
import { deletePostingsCascade } from "../support/delete-orgs";
import { deleteTestOrgs } from "../support/cleanup";
import { loadPageFacts } from "@/lib/farah/page-facts-load";
import { applicantMatchesFilter, effectiveTierFor } from "@/lib/employer/applicant-filters";
import type { Json, TablesInsert, TablesUpdate } from "@/lib/supabase/types";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
  if (!process.env[key]) throw new Error(`Match-score coverage stamp test cannot run: ${key} is not set.`);
}

const users: string[] = [];
const postings: string[] = [];
const orgs: string[] = [];
const resumes: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function newPosting(over: Partial<TablesInsert<"job_postings">> = {}): Promise<string> {
  const row: TablesInsert<"job_postings"> = {
    source_type: "external",
    external_source: "msstamp-test",
    external_url: `https://example.test/${randomUUID()}`,
    title: "MSSTAMP Fixture Role",
    company_name: "MSSTAMP Fixture Co",
    description: "Fixture posting for the coverage stamp suite.",
    structured_jd: { skills: ["sql"] },
    status: "open",
    posted_at: new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
    dedup_fingerprint: randomUUID(),
    ...over,
  };
  const { data, error } = await admin.from("job_postings").insert(row).select("id").single();
  if (error) throw error;
  postings.push(data!.id);
  return data!.id as string;
}

async function stampOf(id: string): Promise<number> {
  const { data, error } = await admin.from("job_postings").select("score_inputs_changed_at").eq("id", id).single();
  if (error) throw error;
  return Date.parse(data!.score_inputs_changed_at);
}

async function resumeStampOf(id: string): Promise<number> {
  const { data, error } = await admin.from("resumes").select("content_changed_at").eq("id", id).single();
  if (error) throw error;
  return Date.parse(data!.content_changed_at);
}

afterAll(async () => {
  await deletePostingsCascade(admin as never, postings);
  if (resumes.length) await admin.from("resumes").delete().in("id", resumes);
  await deleteTestOrgs(orgs);
  await deleteTestUsers(users);
}, 60_000);

describe("job_postings.score_inputs_changed_at (0287): new postings, by created_at", () => {
  it("a new posting is stamped at insert", async () => {
    const before = Date.now() - 2_000;
    const id = await newPosting();
    expect(await stampOf(id)).toBeGreaterThanOrEqual(before);
  });

  it("a value a client supplies at insert is overwritten, so a posting cannot be backdated under a marker", async () => {
    const id = await newPosting({ score_inputs_changed_at: "2001-01-01T00:00:00Z" } as Partial<TablesInsert<"job_postings">>);
    expect(await stampOf(id)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
  });
});

describe("A2: the stamp moves only on a REAL change to an input column", () => {
  async function moved(id: string, patch: TablesUpdate<"job_postings">): Promise<boolean> {
    const before = await stampOf(id);
    await sleep(25);
    const { error } = await admin.from("job_postings").update(patch).eq("id", id);
    if (error) throw error;
    return (await stampOf(id)) > before;
  }

  it("last_checked_at alone resets nothing (the daily re-check touches every posting)", async () => {
    const id = await newPosting();
    expect(await moved(id, { last_checked_at: new Date(Date.now() + 60_000).toISOString() })).toBe(false);
  });

  it("description, company name and location resets nothing", async () => {
    const id = await newPosting();
    expect(await moved(id, { description: "A different description.", company_name: "Another Co", location: "Lagos" })).toBe(false);
  });

  it("writing the SAME title back resets nothing (IS DISTINCT FROM, not \"was assigned\")", async () => {
    const id = await newPosting();
    expect(await moved(id, { title: "MSSTAMP Fixture Role", structured_jd: { skills: ["sql"] } })).toBe(false);
  });

  it("closing a posting resets nothing (the close sweeps pay nothing for this)", async () => {
    const id = await newPosting();
    expect(await moved(id, { status: "closed", closed_at: new Date().toISOString() })).toBe(false);
  });

  it("the TITLE changing resets (the role-family check reads it)", async () => {
    const id = await newPosting();
    expect(await moved(id, { title: "MSSTAMP A Different Role" })).toBe(true);
  });

  it("structured_jd changing resets", async () => {
    const id = await newPosting();
    expect(await moved(id, { structured_jd: { skills: ["sql", "aws"] } })).toBe(true);
  });

  it("seniority changing resets", async () => {
    const id = await newPosting();
    expect(await moved(id, { seniority: "senior" })).toBe(true);
  });

  it("posted_at changing resets (it decides whether the board lists the posting)", async () => {
    const id = await newPosting();
    expect(await moved(id, { posted_at: new Date(Date.now() - 86_400_000).toISOString() })).toBe(true);
  });

  it("an unlisted posting becoming listed resets", async () => {
    const id = await newPosting({ unlisted_at: new Date().toISOString() });
    expect(await moved(id, { unlisted_at: null })).toBe(true);
  });

  it("a closed posting REOPENING resets (it is newly eligible), and closing it again does not", async () => {
    const id = await newPosting();
    await admin.from("job_postings").update({ status: "closed", closed_at: new Date().toISOString() }).eq("id", id);
    expect(await moved(id, { status: "open", closed_at: null })).toBe(true);
    expect(await moved(id, { status: "closed", closed_at: new Date().toISOString() })).toBe(false);
  });
});

describe("an organisation becoming verified stamps its OPEN postings, once (deviation from the plan's reset list, reported)", () => {
  it("false to true stamps the open posting and not the closed one; a later unrelated update to the org stamps nothing", async () => {
    const owner = await createTestUser("msstamp-org-owner");
    users.push(owner.id);
    const { data: org, error } = await admin
      .from("organizations")
      .insert({ name: `MSSTAMP-TEST Org ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: false })
      .select("id")
      .single();
    if (error) throw error;
    orgs.push(org!.id);
    const open = await newPosting({ source_type: "internal", organization_id: org!.id, external_source: null, external_url: null });
    const closed = await newPosting({ source_type: "internal", organization_id: org!.id, external_source: null, external_url: null, status: "closed", closed_at: new Date().toISOString() });
    const [openBefore, closedBefore] = [await stampOf(open), await stampOf(closed)];
    await sleep(25);

    const v = await admin.from("organizations").update({ verified: true }).eq("id", org!.id);
    expect(v.error).toBeNull();
    expect(await stampOf(open)).toBeGreaterThan(openBefore);
    expect(await stampOf(closed)).toBe(closedBefore);

    const afterVerify = await stampOf(open);
    await sleep(25);
    await admin.from("organizations").update({ name: `MSSTAMP-TEST Org Renamed ${randomUUID().slice(0, 8)}` }).eq("id", org!.id);
    expect(await stampOf(open)).toBe(afterVerify);
  }, 60_000);
});

describe("resumes.content_changed_at (0287): base resume CONTENT, including the accept-additions path", () => {
  async function newResume(): Promise<{ userId: string; id: string }> {
    const u = await createTestUser("msstamp-resume");
    users.push(u.id);
    const { data, error } = await admin
      .from("resumes")
      .insert({ user_id: u.id, is_base: true, title: "Base", source: "uploaded", structured_content: { skills: ["sql"] } as unknown as Json })
      .select("id")
      .single();
    if (error) throw error;
    resumes.push(data!.id);
    return { userId: u.id, id: data!.id as string };
  }

  it("the accept-additions write (structured_content only, updated_at never touched) moves the stamp", async () => {
    const { id } = await newResume();
    const before = await resumeStampOf(id);
    await sleep(25);
    // The exact shape of src/app/api/tailoring/accept-additions/route.ts: it updates structured_content and nothing else.
    const { error } = await admin.from("resumes").update({ structured_content: { skills: ["sql", "aws"] } as unknown as Json }).eq("id", id);
    expect(error).toBeNull();
    expect(await resumeStampOf(id)).toBeGreaterThan(before);
  }, 60_000);

  it("a title-only edit moves nothing, and nor does writing identical content back", async () => {
    const { id } = await newResume();
    const before = await resumeStampOf(id);
    await sleep(25);
    await admin.from("resumes").update({ title: "Renamed base" }).eq("id", id);
    await admin.from("resumes").update({ structured_content: { skills: ["sql"] } as unknown as Json }).eq("id", id);
    expect(await resumeStampOf(id)).toBe(before);
  }, 60_000);

  it("a client cannot choose the stamp: a value written alongside a content change is replaced", async () => {
    const { id } = await newResume();
    await sleep(25);
    await admin.from("resumes").update({ structured_content: { skills: ["go"] } as unknown as Json, content_changed_at: "2001-01-01T00:00:00Z" } as never).eq("id", id);
    expect(await resumeStampOf(id)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
    const keep = await resumeStampOf(id);
    await sleep(25);
    await admin.from("resumes").update({ title: "Another title", content_changed_at: "2001-01-01T00:00:00Z" } as never).eq("id", id);
    expect(await resumeStampOf(id)).toBe(keep);
  }, 60_000);
});

describe("match_score_coverage is service-role only (0287)", () => {
  it("the service role can write and read a marker", async () => {
    const u = await createTestUser("msstamp-marker");
    users.push(u.id);
    const { data: r, error: re } = await admin
      .from("resumes")
      .insert({ user_id: u.id, is_base: true, title: "Base", source: "uploaded", structured_content: { skills: [] } as unknown as Json })
      .select("id, content_changed_at")
      .single();
    if (re) throw re;
    resumes.push(r!.id);
    const up = await admin.from("match_score_coverage").upsert({
      user_id: u.id,
      scored_through: new Date().toISOString(),
      resume_id: r!.id,
      resume_stamp: r!.content_changed_at,
      scoring_version: 1060,
    });
    expect(up.error).toBeNull();
    const read = await admin.from("match_score_coverage").select("user_id").eq("user_id", u.id).maybeSingle();
    expect(read.data?.user_id).toBe(u.id);
  }, 60_000);

  it("a signed-in user can neither read nor write it, their own row or anyone's", async () => {
    const me = await createAuthedTestUser("msstamp-authed");
    users.push(me.id);
    const read = await me.client.from("match_score_coverage").select("user_id");
    expect(read.error, "an authenticated user read the marker table").not.toBeNull();
    const write = await me.client.from("match_score_coverage").insert({
      user_id: me.id,
      scored_through: new Date().toISOString(),
      resume_id: randomUUID(),
      resume_stamp: new Date().toISOString(),
      scoring_version: 1,
    });
    expect(write.error, "an authenticated user wrote the marker table").not.toBeNull();
  }, 60_000);
});

describe("plan (b)(4): a MISSING score row is handled, not an error", () => {
  it("Farah, asked about a job with no stored score, says \"no score yet\" and does not fail", async () => {
    const u = await createTestUser("msstamp-farah");
    users.push(u.id);
    const job = await newPosting();
    const facts = await loadPageFacts({ kind: "jobs", supabase: admin, userId: u.id, ids: { jobId: job } });
    expect(facts.facts).toContain("This job: no score yet.");
    expect(facts.facts).toContain("no top matches yet.");
  }, 60_000);

  it("the employer applicants filter treats a null score as an unscored applicant (no tier, governed only by hideUnscored)", () => {
    expect(effectiveTierFor(null, null)).toBeNull();
    // Unscored is governed ONLY by hideUnscored, never by the tier chips: a chip selected for "excellent" does not hide an applicant who has no score.
    expect(applicantMatchesFilter(null, null, { tiers: ["excellent"], hideUnscored: false, screening: undefined }, null)).toBe(true);
    expect(applicantMatchesFilter(null, null, { tiers: [], hideUnscored: true, screening: undefined }, null)).toBe(false);
  });

  it("employer_job_applicants returns an applicant who has no stored score, with a null score, rather than dropping them", async () => {
    const owner = await createAuthedTestUser("msstamp-emp-owner");
    const seeker = await createTestUser("msstamp-emp-seeker");
    users.push(owner.id, seeker.id);
    const { data: org, error: oe } = await admin
      .from("organizations")
      .insert({ name: `MSSTAMP-TEST Org ${randomUUID().slice(0, 8)}`, created_by: owner.id, verified: true })
      .select("id")
      .single();
    if (oe) throw oe;
    orgs.push(org!.id);
    await admin.from("organization_members").insert({ organization_id: org!.id, user_id: owner.id, role: "owner" });
    const job = await newPosting({ source_type: "internal", organization_id: org!.id, external_source: null, external_url: null });
    const { error: ae } = await admin.from("applications").insert({ user_id: seeker.id, job_posting_id: job, applied_at: new Date().toISOString() });
    if (ae) throw ae;

    const { data, error } = await owner.client.rpc("employer_job_applicants", { p_job_posting_id: job });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data![0].match_score).toBeNull();
  }, 60_000);
});
