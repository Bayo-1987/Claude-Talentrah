/**
 * CLOSED-JOB-APPLY: the job page of a closed or removed posting offers no way to apply, signed in or out, and keeps what is the seeker's own (the status line, "Applied",
 * removing a save, Tailor, Ask Farah). The REAL page function is rendered; only the database is faked and the two client widgets that need a router are stubbed.
 * Every row and address here is invented.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeMatchDb } from "../support/fake-match-db";

const h = vi.hoisted(() => ({ session: null as unknown, admin: null as unknown }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => h.admin }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.session }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/components/jobs/screening-gate-apply", () => ({ ScreeningGateApply: () => <span>SCREENING-AND-ASSESSMENT-FORM</span> }));
vi.mock("@/components/jobs/farah-job-menu", () => ({ FarahJobMenu: () => <span>ASK-FARAH-MENU</span> }));

import JobDetailPage from "@/app/(app)/jobs/[id]/page";

/** Invented, and built at run time so no address is written into the source. */
const ADDRESS = ["careers", "example.test"].join("@");

const USER = "00000000-0000-4000-8000-000000000001";
let serial = 0;

type Over = Record<string, unknown>;
function posting(id: string, over: Over) {
  return {
    id,
    source_type: "internal",
    organization_id: "00000000-0000-4000-8000-0000000000f0",
    organizations: { verified: true },
    title: "Welder",
    company_name: "Fixture Co",
    company_logo_url: null,
    description: "A real posting.",
    location: "Lagos, Nigeria",
    work_type: null,
    seniority: null,
    employment_type: null,
    years_experience_min: null,
    structured_jd: { skills: ["welding"] },
    status: "open",
    posted_at: new Date().toISOString(),
    last_checked_at: null,
    external_url: null,
    external_source: null,
    apply_email: null,
    apply_link_kind: null,
    apply_link_host: null,
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_unit: null,
    expires_at: null,
    expires_at_source: null,
    banner_path: null,
    import_feed_id: null,
    admin_review_decision: null,
    ...over,
  };
}

interface Visit {
  posting?: Over;
  signedIn?: boolean;
  stage?: string | null;
  resume?: boolean;
  questions?: boolean;
  applyLink?: string;
}

async function visit({ posting: over = {}, signedIn = true, stage = null, resume = true, questions = false, applyLink }: Visit = {}): Promise<string> {
  // A fresh id each time: the page's per-request job loader is memoised on the id.
  const id = `00000000-0000-4000-8000-${String((serial += 1)).padStart(12, "0")}`;
  const db = makeFakeMatchDb({
    tables: {
      profiles: [{ id: USER }],
      job_postings: [posting(id, over)],
      resumes: resume ? [{ user_id: USER, is_base: true, structured_content: { contact: {}, experience: [], education: [], projects: [], certifications: [], skills: ["welding"] } }] : [],
      applications: stage ? [{ id: "a-1", user_id: USER, job_posting_id: id, stage }] : [],
      job_posting_screening_questions: questions ? [{ id: "q-1", job_posting_id: id, question_text: "Do you weld?", question_type: "yes_no", required: true, sort_order: 0 }] : [],
      job_posting_assessments: [],
      job_posting_assessment_files: [],
    },
  });
  const from = (db.client as unknown as { from: (t: string) => unknown }).from;
  h.session = {
    from: (table: string) => from(table),
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: USER, email: null, app_metadata: {}, user_metadata: {} } : null }, error: null }) },
  };
  h.admin = makeFakeMatchDb({ tables: { match_scores: [], applications: [], auto_apply_queue: [], country_default_events: [] } }).client;
  const page = await JobDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(applyLink ? { applyLink } : {}) });
  return renderToStaticMarkup(page);
}

/** The action row only: the description is the employer's own text and may say "apply". */
const actions = (html: string) => {
  const start = html.indexOf('data-farah-avoid="true"');
  const end = html.indexOf('data-testid="job-full-description"');
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, end);
};

/** Each kind of apply control the page has, and the posting that shows it when open. */
const KINDS: Array<[string, Visit, RegExp[]]> = [
  ["an external link-out with a link and an address", { posting: { source_type: "external", external_url: "https://careers.fixture.test/1", apply_email: ADDRESS } }, [/Apply on company site/, /href="https:\/\/careers\.fixture\.test\/1"/, /mailto:/, /Mark as applied/]],
  ["an imported posting", { posting: { import_feed_id: "11111111-1111-4111-8111-111111111111", external_url: "https://careers.fixture.test/2" } }, [/Apply on company site/, /Mark as applied/]],
  ["an employer's posting taking email", { posting: { apply_email: ADDRESS } }, [/Apply by email/, /mailto:/, /Mark as applied/]],
  ["an employer's posting with a career-site link", { posting: { apply_link_kind: "company", apply_link_host: "careers.fixture.test" } }, [/Apply on company site/, /\/go"/, /Mark as applied/]],
  ["in-app apply with no resume yet", { resume: false }, [/Add a resume to apply/]],
  ["in-app apply with screening questions", { questions: true }, [/SCREENING-AND-ASSESSMENT-FORM/]],
  ["plain in-app apply", {}, [/>Apply<\/button>/]],
];

const ANY_WAY_TO_APPLY = /Apply on company site|View on company site|Apply by email|mailto:|Mark as applied|Add a resume to apply|SCREENING-AND-ASSESSMENT-FORM|>Apply<\/button>|to apply|\/go"|careers\.fixture\.test|careers@|Copy address/;

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

/** EXPIRED-AT-READ: still 'open' in the database, the sweep not yet run. */
const PAST = new Date(Date.now() - 3_600_000).toISOString();
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

describe.each(KINDS)("%s", (_name, setup, present) => {
  it("open: the control is there", async () => {
    const html = actions(await visit(setup));
    for (const control of present) expect(html).toMatch(control);
  });

  it("draft: unchanged, the control is there", async () => {
    const html = actions(await visit({ ...setup, posting: { ...setup.posting, status: "draft" } }));
    for (const control of present) expect(html).toMatch(control);
  });

  it.each(["closed", "removed"])("%s: no way to apply, and the status line says why", async (status) => {
    const html = await visit({ ...setup, posting: { ...setup.posting, status } });
    expect(actions(html)).not.toMatch(ANY_WAY_TO_APPLY);
    expect(html).toContain("This posting is no longer open.");
  });

  it("open but past its closing date: no way to apply, no new Save, and the status line says why", async () => {
    const html = await visit({ ...setup, posting: { ...setup.posting, expires_at: PAST } });
    expect(actions(html)).not.toMatch(ANY_WAY_TO_APPLY);
    expect(actions(html)).not.toMatch(/>Save<\/button>/);
    expect(html).toContain("This posting is no longer open.");
  });

  it("open with a closing date ahead: the control is there", async () => {
    const html = actions(await visit({ ...setup, posting: { ...setup.posting, expires_at: FUTURE } }));
    for (const control of present) expect(html).toMatch(control);
  });
});

describe.each(["closed", "removed"])("a %s posting keeps what is the seeker's own", (status) => {
  it("offers no new Save, and keeps Tailor and Ask Farah", async () => {
    const html = actions(await visit({ posting: { status } }));
    expect(html).not.toMatch(/>Save<\/button>/);
    expect(html).toContain("Tailor my resume for this");
    expect(html).toContain("ASK-FARAH-MENU");
  });

  it("saved: only the removal of the save", async () => {
    const html = actions(await visit({ posting: { status, external_url: "https://careers.fixture.test/3", source_type: "external" }, stage: "saved" }));
    expect(html).toContain("Saved — remove");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
  });

  it("applied: the Applied mark stays", async () => {
    const html = actions(await visit({ posting: { status }, stage: "applied" }));
    expect(html).toMatch(/>Applied<\/span>/);
    expect(html).not.toMatch(ANY_WAY_TO_APPLY);
  });

  it("does not repeat the failed-careers-link message, which tells the seeker to try again", async () => {
    expect(await visit({ posting: { status }, applyLink: "recheck-failed" })).not.toContain("careers link");
  });
});

describe("signed out", () => {
  const external = { source_type: "external", external_url: "https://careers.fixture.test/4" };

  it("open: create an account to apply, and the company link", async () => {
    const html = actions(await visit({ posting: external, signedIn: false }));
    expect(html).toContain("Create a free account to apply");
    expect(html).toContain("View on company site");
  });

  it("draft: the company link stays, as before", async () => {
    expect(actions(await visit({ posting: { ...external, status: "draft" }, signedIn: false }))).toContain("View on company site");
  });

  it("open but past its closing date: neither", async () => {
    const html = await visit({ posting: { ...external, expires_at: PAST }, signedIn: false });
    expect(actions(html)).not.toMatch(ANY_WAY_TO_APPLY);
    expect(html).toContain("This posting is no longer open.");
  });

  it("open with a closing date ahead: both, as with no date", async () => {
    const html = actions(await visit({ posting: { ...external, expires_at: FUTURE }, signedIn: false }));
    expect(html).toContain("Create a free account to apply");
    expect(html).toContain("View on company site");
  });

  it.each(["closed", "removed"])("%s: neither", async (status) => {
    const html = await visit({ posting: { ...external, status }, signedIn: false });
    expect(actions(html)).not.toMatch(ANY_WAY_TO_APPLY);
    expect(html).toContain("This posting is no longer open.");
  });
});

it("open, with a failed careers link: the message is still shown", async () => {
  expect(await visit({ applyLink: "recheck-failed" })).toContain("careers link");
});

// SITEMAP-CAP, owner 29 Dec: JobPosting markup is emitted on employer jobs only. The rest of an outside job's page is as before.
describe("JobPosting markup on the job page", () => {
  const described = { description: "Own the queue and answer customers well.", location: "Lagos, Nigeria" };

  it("an employer job still carries it", async () => {
    const html = await visit({ posting: { ...described, source_type: "internal" }, signedIn: false });
    expect(html).toContain('"@type":"JobPosting"');
  });

  it("an outside job carries none, and keeps its title and description", async () => {
    const html = await visit({ posting: { ...described, source_type: "external", external_url: "https://careers.fixture.test/9" }, signedIn: false });
    expect(html).not.toContain("JobPosting");
    expect(html).toContain("Own the queue and answer customers well.");
  });
});
