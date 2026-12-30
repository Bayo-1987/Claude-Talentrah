/**
 * JOB-PAGE-FALSE-404: a job-page read that FAILS is never "not found", no read waits past its limit, and a failed read never
 * leaves an apply control that skips the screening questions or the assessment. The REAL page, loader and server client are
 * used; only the network is faked (a PostgREST that can fail or hang), so the limit and the no-retry setting are the real ones.
 * Every row is invented.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ session: null as unknown, links: (async () => []) as () => Promise<unknown> }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }), headers: async () => new Headers() }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), getOptionalUser: async () => h.session }));
vi.mock("@/lib/jobs/country-events", () => ({ logCountryDefaultEvent: async () => {} }));
vi.mock("@/lib/seo/public-jobs-cache", () => ({ cachedJobLandingLinks: () => h.links() }));
vi.mock("@/components/jobs/screening-gate-apply", () => ({ ScreeningGateApply: () => <span>SCREENING-AND-ASSESSMENT-FORM</span> }));
vi.mock("@/components/jobs/farah-job-menu", () => ({ FarahJobMenu: () => <span>ASK-FARAH-MENU</span> }));

import JobDetailPage, { generateMetadata } from "@/app/(app)/jobs/[id]/page";
import Image from "@/app/(app)/jobs/[id]/opengraph-image";
import { JOB_PAGE_DEADLINE_MS, JOB_PAGE_READ_LIMIT_MS, jobForRequest, supersededTargetFor } from "@/app/(app)/jobs/[id]/job-for-request";
import { createClient } from "@/lib/supabase/server";

type Fault = "timeout" | "unavailable" | "hang";
type Read = "job" | "superseded" | "siblings" | "resume" | "application" | "questions" | "assessment" | "files" | "submission";

const ID = "00000000-0000-4000-8000-00000000a001";
const TARGET = "00000000-0000-4000-8000-00000000a002";

const posting = () => ({
  id: ID,
  source_type: "internal",
  organization_id: "00000000-0000-4000-8000-0000000000f0",
  organizations: { verified: true },
  title: "Welder",
  company_name: "Fixture Co",
  description: "A real posting.",
  location: "Lagos, Nigeria",
  work_type: null,
  structured_jd: { skills: ["welding"] },
  status: "open",
  posted_at: new Date().toISOString(),
  expires_at: null,
  external_url: null,
  external_source: null,
  apply_email: null,
  apply_link_kind: null,
  apply_link_host: null,
  import_feed_id: null,
  banner_path: null,
});

let faults: Partial<Record<Read, Fault>>;
let rows: Partial<Record<Read, unknown>>;
let asked: Read[];

function readOf(url: URL): Read {
  const path = url.pathname.replace("/rest/v1/", "");
  if (path === "job_postings") return url.searchParams.has("company_name") ? "siblings" : "job";
  return ({
    "rpc/superseded_job_target": "superseded",
    resumes: "resume",
    applications: "application",
    job_posting_screening_questions: "questions",
    job_posting_assessments: "assessment",
    job_posting_assessment_files: "files",
    application_assessment_submissions: "submission",
  } as Record<string, Read>)[path];
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  faults = {};
  rows = { job: [posting()], superseded: null, siblings: [], resume: [], application: [], questions: [], assessment: [], files: [], submission: [] };
  asked = [];
  h.session = null;
  h.links = async () => [];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://db.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-test-key");
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => {
    const read = readOf(new URL(String(input)));
    asked.push(read);
    const fault = faults[read];
    if (fault === "timeout") return Promise.resolve(answer({ code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null }, 500));
    if (fault === "unavailable") return Promise.resolve(answer({ code: "PGRST002", message: "unavailable", details: null, hint: null }, 503));
    if (fault === "hang") return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
    return Promise.resolve(answer(rows[read]));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const log = () => vi.spyOn(console, "error").mockImplementation(() => {});
const params = () => ({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
const render = async () => renderToStaticMarkup(await JobDetailPage(params()));
/** What a render ends in: the page, Next's 404 or redirect signal, or an ordinary error (which Next answers 500). */
async function outcome(run: () => Promise<unknown>): Promise<"ok" | "404" | "redirect" | "error"> {
  try {
    await run();
    return "ok";
  } catch (e) {
    const digest = String((e as { digest?: string }).digest ?? "");
    if (digest.includes("404")) return "404";
    if (digest.startsWith("NEXT_REDIRECT")) return "redirect";
    return "error";
  }
}

const signedIn = () => {
  h.session = { user: { id: "00000000-0000-4000-8000-000000000001" }, profile: {} };
  rows.resume = [{ structured_content: { contact: {}, experience: [], education: [], projects: [], certifications: [], skills: ["welding"] } }];
};

const ENTRIES: Array<[string, () => Promise<unknown>]> = [
  ["the page", () => JobDetailPage(params())],
  ["its metadata", () => generateMetadata(params())],
  ["its share image", () => Image({ params: Promise.resolve({ id: ID }) })],
];

describe("a failed read is never 'not found'", () => {
  it.each(ENTRIES)("%s: an errored job read is an error, asked ONCE and logged without ids", async (_, run) => {
    faults.job = "timeout";
    const spy = log();
    expect(await outcome(run)).toBe("error");
    expect(asked.filter((r) => r === "job")).toHaveLength(1);
    expect(spy.mock.calls.map((c) => c.join(" "))).toEqual(["[jobs] read failed: job (57014)"]);
  });

  it("a 503 is not retried either (the library would wait 1 + 2 + 4 s and try four times)", async () => {
    faults.job = "unavailable";
    log();
    expect(await outcome(() => jobForRequest(ID))).toBe("error");
    expect(asked).toEqual(["job"]);
  });

  it.each(ENTRIES)("%s: no row and no error is still a 404", async (_, run) => {
    rows.job = [];
    expect(await outcome(run)).toBe("404");
  });

  it.each(ENTRIES.slice(0, 2))("%s: a superseded id still redirects", async (_, run) => {
    rows.job = [];
    rows.superseded = TARGET;
    expect(await outcome(run)).toBe("redirect");
  });

  it.each(ENTRIES.slice(0, 2))("%s: a failed superseded lookup is an error, not a 404", async (_, run) => {
    rows.job = [];
    faults.superseded = "timeout";
    const spy = log();
    expect(await outcome(run)).toBe("error");
    expect(String(spy.mock.calls[0][0])).toBe("[jobs] read failed: superseded job (57014)");
  });

  it("supersededTargetFor: the id, nothing, or an error", async () => {
    rows.superseded = TARGET;
    await expect(supersededTargetFor(ID)).resolves.toBe(TARGET);
    rows.superseded = null;
    await expect(supersededTargetFor(ID)).resolves.toBeNull();
  });

  it("a closed posting is still drawn, with its status line and no apply control", async () => {
    rows.job = [{ ...posting(), status: "closed" }];
    const html = await render();
    expect(html).toContain("Welder");
    expect(html).toMatch(/no longer open/i);
    expect(html).not.toContain("SCREENING-AND-ASSESSMENT-FORM");
  });
});

describe("every read has a time limit", () => {
  it("is 4 seconds for one read and 12 for all that follow one another, under the function's 15", () => {
    expect(JOB_PAGE_READ_LIMIT_MS).toBe(4000);
    expect(JOB_PAGE_DEADLINE_MS).toBe(12000);
  });

  it("reads that follow one another stop at the total, not one limit each", async () => {
    faults.job = "hang";
    const supabase = await createClient({ limit: { readMs: 300, totalMs: 500 } });
    const start = Date.now();
    const took: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { error } = await supabase.from("job_postings").select("id");
      expect(error).not.toBeNull();
      took.push(Date.now() - start);
    }
    expect(took[0]).toBeGreaterThanOrEqual(280); // the first had its own full limit
    expect(took[2]).toBeLessThan(750); // three limits would be 900
  });

  it("a job read that never answers fails in under 15 s, logged as a timeout", async () => {
    faults.job = "hang";
    const spy = log();
    const start = Date.now();
    expect(await outcome(render)).toBe("error");
    expect(Date.now() - start).toBeGreaterThanOrEqual(JOB_PAGE_READ_LIMIT_MS - 200);
    expect(Date.now() - start).toBeLessThan(8000);
    expect(String(spy.mock.calls[0][0])).toBe("[jobs] read failed: job (timeout)");
  }, 20000);

  it("category counts that never answer are left out, and the page is drawn", async () => {
    h.links = () => new Promise(() => {});
    const spy = log();
    const start = Date.now();
    const html = await render();
    expect(Date.now() - start).toBeLessThan(8000);
    expect(html).toContain("Welder");
    expect(html).not.toContain("Explore more");
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain("[jobs] read failed: category counts (timeout)");
  }, 20000);

  it("a signed-in reader whose questions, assessment and counts all hang gets an error in one limit, not three", async () => {
    signedIn();
    faults.questions = "hang";
    faults.assessment = "hang";
    h.links = () => new Promise(() => {});
    log();
    const start = Date.now();
    expect(await outcome(render)).toBe("error");
    expect(Date.now() - start).toBeLessThan(8000);
  }, 20000);

  it("sibling postings that never answer leave the title short, and the metadata is built", async () => {
    faults.siblings = "hang";
    log();
    const start = Date.now();
    await expect(generateMetadata(params())).resolves.toMatchObject({ title: expect.stringContaining("Welder") });
    expect(Date.now() - start).toBeLessThan(8000);
  }, 20000);
});

describe("questions and assessment: no apply control that skips them", () => {
  const gate = () => {
    rows.questions = [{ id: "q-1", question_text: "Do you weld?", question_type: "yes_no", required: true }];
    rows.assessment = [{ id: "as-1", title: "Weld test", instructions: null, exercise_link: null, required: true }];
  };

  it("POSITIVE CONTROL: read in full, a signed-in reader gets the form", async () => {
    signedIn();
    gate();
    expect(await render()).toContain("SCREENING-AND-ASSESSMENT-FORM");
  });

  it.each(["questions", "assessment", "files"] as Read[])("a failed %s read makes the page error for someone who could apply", async (read) => {
    signedIn();
    gate();
    faults[read] = "timeout";
    log();
    expect(await outcome(render)).toBe("error");
  });

  it.each(["questions", "assessment"] as Read[])("signed out, the %s read is not made, so its failure cannot touch the page", async (read) => {
    faults[read] = "timeout";
    const spy = log();
    const html = await render();
    expect(html).toContain("Welder");
    expect(html).not.toContain("SCREENING-AND-ASSESSMENT-FORM");
    expect(asked).not.toContain(read);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a link-out job draws for a signed-in reader too: its apply control asks no questions", async () => {
    signedIn();
    rows.job = [{ ...posting(), source_type: "external", external_url: "https://careers.fixture.test/1" }];
    faults.questions = "timeout";
    log();
    expect(await render()).toContain("Apply on company site");
  });

  it.each(["resume", "application"] as Read[])("a failed %s read draws the page as before, and says so once", async (read) => {
    signedIn();
    faults[read] = "timeout";
    const spy = log();
    expect(await outcome(render)).toBe("ok");
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual([`[jobs] read failed: ${read === "resume" ? "base resume" : "application"} (57014)`]);
  });
});

/**
 * JOB-PAGE-PREFETCH-AND-EXTRA-READS: the questions, the assessment and its files are read only for a reader the page can use them
 * for. A crawler, a signed-out visitor and every reader of an outside job cost three reads less.
 */
describe("the questions, assessment and file reads are made only where the page uses them", () => {
  const THREE: Read[] = ["questions", "assessment", "files"];
  const made = () => asked.filter((r) => THREE.includes(r)).sort();
  const gate = () => {
    rows.questions = [{ id: "q-1", question_text: "Do you weld?", question_type: "yes_no", required: true }];
    rows.assessment = [{ id: "as-1", title: "Weld test", instructions: null, exercise_link: null, required: true }];
  };
  const outside = () => (rows.job = [{ ...posting(), source_type: "external", external_url: "https://careers.fixture.test/1" }]);
  const imported = () => (rows.job = [{ ...posting(), import_feed_id: "11111111-1111-4111-8111-111111111111", external_url: "https://careers.fixture.test/2" }]);
  const byEmail = () => (rows.job = [{ ...posting(), apply_email: ["careers", "example.test"].join(String.fromCharCode(64)) }]);
  const applied = () => {
    rows.application = [{ id: "a-1", stage: "applied" }];
    rows.submission = [{ id: "s-1", application_assessment_response_files: [{ original_filename: "cv.pdf" }] }];
  };

  it.each([
    ["an employer's job", () => {}],
    ["an outside job", outside],
    ["an imported job", imported],
  ] as Array<[string, () => unknown]>)("signed out, %s: none of the three, and the job is drawn", async (_, arrange) => {
    gate();
    arrange();
    expect(await render()).toContain("Welder");
    expect(made()).toEqual([]);
  });

  it.each([
    ["an outside job", outside],
    ["an imported job", imported],
    ["an employer's job taking email, not applied to", byEmail],
  ] as Array<[string, () => unknown]>)("signed in, %s: none of the three", async (_, arrange) => {
    signedIn();
    gate();
    arrange();
    expect(await render()).not.toContain("SCREENING-AND-ASSESSMENT-FORM");
    expect(made()).toEqual([]);
  });

  it("signed in, an employer's gated job: all three, and the form", async () => {
    signedIn();
    gate();
    expect(await render()).toContain("SCREENING-AND-ASSESSMENT-FORM");
    expect(made()).toEqual(["assessment", "files", "questions"]);
  });

  it.each([
    ["an open job", () => {}],
    ["a job that has since closed", () => (rows.job = [{ ...posting(), status: "closed" }])],
    ["a job that now takes email", byEmail],
  ] as Array<[string, () => unknown]>)("applied, %s: still says what was submitted", async (_, arrange) => {
    signedIn();
    gate();
    applied();
    arrange();
    const html = await render();
    expect(html).toContain("Submitted with cv.pdf");
    expect(made()).toEqual(["assessment", "files", "questions"]);
  });

  it("the three still run beside the other reads, not after them", async () => {
    signedIn();
    faults.application = "hang";
    faults.questions = "hang";
    log();
    const start = Date.now();
    expect(await outcome(render)).toBe("error");
    expect(Date.now() - start).toBeLessThan(JOB_PAGE_READ_LIMIT_MS + 1500); // one limit, not one after the other
  }, 20000);
});
