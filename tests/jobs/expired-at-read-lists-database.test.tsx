/**
 * EXPIRED-AT-READ part 3: every list, sender and scan leaves out an open job whose closing date has passed, and keeps one with no date, a date ahead, or a date-only deadline on
 * its last day. Run against a real database, so the database evaluates the same filter the product sends. Ingest against the same database: an import never reopens a job past its date.
 *
 * The senders, the refresh and the sweep are global jobs and other files share this database, so `only` confines what each reads or writes in ONE table to this file's own rows
 * while it runs. The job_postings filter under test is still evaluated by the database. No push goes out (the push gate is automocked), so no ledger row is written.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { randomUUID } from "node:crypto";

// Plain automocks and importOriginal spreads only (the mock-factory ratchet).
vi.mock("next/server");
vi.mock("next/headers");
vi.mock("@/lib/supabase/server");
vi.mock("@/lib/jobs/country-events");
vi.mock("@/lib/jobs/sources.config");
vi.mock("@/lib/jobs/sources/schema-org");
vi.mock("@/lib/seo/og-card");
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-user")>()), requireUser: vi.fn(), getOptionalUser: vi.fn() }));
// The revalidations do nothing, and the data cache passes straight through: the sitemap reads its jobs through it.
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (read: unknown) => read }));
vi.mock("@/lib/notifications/new-applicant/push-gates");
const only = vi.hoisted(() => ({ filter: null as null | { table: string; column: string; value: string } }));
vi.mock("@/lib/supabase/service-role", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/service-role")>();
  const narrow = (builder: Record<string, unknown>, column: string, value: string) =>
    new Proxy(builder, {
      get(target, prop) {
        const member = Reflect.get(target, prop) as unknown;
        if (typeof member !== "function") return member;
        if (prop !== "select" && prop !== "update") return member.bind(target);
        return (...args: unknown[]) => (member.apply(target, args) as { eq: (c: string, v: string) => unknown }).eq(column, value);
      },
    });
  return {
    ...actual,
    createServiceRoleClient: () => {
      const client = actual.createServiceRoleClient();
      return new Proxy(client, {
        get(target, prop) {
          if (prop !== "from") {
            const member = Reflect.get(target, prop) as unknown;
            return typeof member === "function" ? member.bind(target) : member;
          }
          return (table: string) => {
            const builder = target.from(table as never) as unknown as Record<string, unknown>;
            return only.filter?.table === table ? narrow(builder, only.filter.column, only.filter.value) : builder;
          };
        },
      });
    },
  };
});
vi.mock("@/lib/employer/membership", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/employer/membership")>()), requireEmployer: vi.fn() }));
vi.mock("@/lib/flags/read", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/flags/read")>()), isFeatureEnabled: vi.fn(async (flag: string) => flag !== "job_supersession" && flag !== "ingest_llm_enrichment") }));
const sent = vi.hoisted(() => [] as Array<{ to: string; subject: string; text: string }>);
vi.mock("@/lib/resend/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend/client")>()),
  getResendClient: () => ({ emails: { send: async (payload: { to: string; subject: string; text: string }) => (sent.push(payload), { data: { id: "stub" }, error: null }) } }),
}));

import { after } from "next/server";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { getOptionalUser, requireUser } from "@/lib/auth/require-user";
import { JOB_SOURCES } from "@/lib/jobs/sources.config";
import { fetchSchemaOrgJobs } from "@/lib/jobs/sources/schema-org";
import { renderOgCard } from "@/lib/seo/og-card";
import JobsPage from "@/app/(app)/jobs/(feed)/page";
import OgImage from "@/app/(app)/jobs/[id]/opengraph-image";
import { siblingPostingsFor } from "@/app/(app)/jobs/[id]/job-for-request";
import sitemap from "@/app/sitemap";
import { JobCard } from "@/components/jobs/job-card";
import { FilterBar } from "@/components/jobs/filter-bar";
import { loadCityJobs, loadCountryRemoteJobs, loadOpenJobsPreview, loadRemoteJobs } from "@/lib/seo/landing-page-data";
import { scanAndQueue } from "@/lib/auto-apply/queue";
import { fetchListablePending } from "@/lib/auto-apply/listable-pending";
import { sendJobMatchDigest } from "@/lib/digest/send";
import { sendWinbackEmails } from "@/lib/notifications/win-back/send";
import { sendProactiveMatchAlerts } from "@/lib/notifications/proactive-match-alert/send";
import { loadPageFacts } from "@/lib/farah/page-facts-load";
import { runMatchScoreRefreshJob } from "@/lib/matching/refresh-job";
import { realDeps } from "@/lib/matching/rescore-stale-job";
import { listPromotableJobs } from "@/lib/employer/campaign-queries";
import { feedFreshness } from "@/lib/admin/ops/queries";
import { enrichThinPostings } from "@/lib/jobs/enrich-thin";
import { requestJobReviewAction } from "@/lib/employer/actions";
import { requireEmployer } from "@/lib/employer/membership";
import { isFeatureEnabled } from "@/lib/flags/read";
import { closeStaleExternalPostings } from "@/lib/jobs/expiry";
import { ingestAllSources } from "@/lib/jobs/ingest";
import { computeDedupFingerprint } from "@/lib/jobs/dedup";
import { admin, createAuthedTestUser, deleteTestUsers, type DB } from "../support/auth";
import { deleteTestOrgs } from "../support/cleanup";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) if (!process.env[key]) throw new Error(`cannot run: ${key} is not set.`);

const RUN = randomUUID().slice(0, 8);
const SOURCE = `expired-read-${RUN}`;
const COMPANY = `Zq ${RUN} Company`;
const SKILLS = [`zq${RUN}alpha`, `zq${RUN}bravo`, `zq${RUN}charlie`, `zq${RUN}delta`, `zq${RUN}echo`, `zq${RUN}foxtrot`, `zq${RUN}golf`, `zq${RUN}hotel`];
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
/** A date-only deadline as ingest stores it: the end of that day (UTC). */
const endOfToday = `${new Date().toISOString().slice(0, 10)}T23:59:59.999Z`;

type Kind = "expired" | "nodate" | "future" | "today";
const KINDS: Kind[] = ["expired", "nodate", "future", "today"];
const LIVE: Kind[] = ["nodate", "future", "today"];
const title = (k: Kind) => `Zq${RUN} ${k} Engineer`;
const ids = {} as Record<Kind, string>;
const internalIds = {} as Record<Kind, string>;
const users: string[] = [];
const extraPostings: string[] = [];
let orgId = "";
let seeker: { id: string; email: string; client: DB };
let scanner: { id: string; email: string; client: DB };
const startedAt = new Date(Date.now() - 60_000).toISOString();

const resume = { contact: { fullName: "Zq Seeker" }, summary: "Engineer", experience: [{ title: "Engineer", company: "Past Co", bullets: [`Used ${SKILLS.join(", ")}`] }], education: [], skills: SKILLS };
const explanation = { matchedSkills: SKILLS, missingSkills: [], seniorityAlignment: "aligned", roleFit: "aligned" };

const ok = <T,>(r: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
};

async function insertPosting(over: Record<string, unknown>): Promise<string> {
  const row = ok(
    await admin
      .from("job_postings")
      .insert({
        source_type: "external", title: title("nodate"), company_name: COMPANY, location: "Lagos, Nigeria", work_type: "remote",
        // Long enough for the sitemap, which leaves out a thin outside job.
        description: "A role invented for a test. ".repeat(20),
        structured_jd: { skills: SKILLS, keywords: SKILLS }, external_url: `https://example.test/${randomUUID()}`, external_source: SOURCE, status: "open",
        posted_at: new Date().toISOString(), last_checked_at: new Date().toISOString(), dedup_fingerprint: `expired-read-${randomUUID()}`, ...over,
      } as never)
      .select("id")
      .single(),
  ) as { id: string };
  extraPostings.push(row.id);
  return row.id;
}

/** Fails naming the surface; `seen` is what the surface offered, as kinds. */
function onlyLive(seen: string[], surface: string) {
  expect(KINDS.filter((k) => seen.includes(k)), surface).toEqual(LIVE);
}
const kindsOfIds = (found: string[], map: Record<Kind, string> = ids) => KINDS.filter((k) => found.includes(map[k]));
const kindsInText = (text: string) => KINDS.filter((k) => text.includes(title(k)));

async function makeSeeker(prefix: string) {
  const u = await createAuthedTestUser(prefix, { first_name: "Zq", country: "Nigeria" });
  users.push(u.id);
  ok(await admin.from("resumes").insert({ user_id: u.id, title: "Base", is_base: true, structured_content: resume as never }).select("id"));
  return u;
}

beforeAll(async () => {
  seeker = await makeSeeker("expired-read-seeker");
  scanner = await makeSeeker("expired-read-scanner");
  const expiry: Record<Kind, string | null> = { expired: at(-HOUR), nodate: null, future: at(72 * HOUR), today: endOfToday };
  const org = ok(await admin.from("organizations").insert({ name: COMPANY, domain: `zq-${RUN}.test`, verified: true, created_by: seeker.id } as never).select("id").single()) as { id: string };
  orgId = org.id;
  for (const k of KINDS) {
    ids[k] = await insertPosting({ title: title(k), expires_at: expiry[k], expires_at_source: expiry[k] ? "stated" : null });
    internalIds[k] = await insertPosting({
      title: `Zq${RUN} own ${k}`, company_name: `${COMPANY} Own`, source_type: "internal", organization_id: orgId, external_source: null, external_url: null, location: "Nowhere",
      work_type: "onsite", structured_jd: {}, expires_at: expiry[k], expires_at_source: null,
    });
    ok(await admin.from("match_scores").insert({ user_id: seeker.id, job_posting_id: ids[k], score: k === "expired" ? 99 : 92, tier: "excellent", explanation: explanation as never }).select("id"));
  }
  const prefs = { job_match_digest: true, win_back_email: true, proactive_match_alert: true, digest_last_sent_at: null, win_back_last_sent_at: null };
  ok(await admin.from("email_preferences").update(prefs).eq("user_id", seeker.id).select("user_id"));
  ok(await admin.from("profiles").update({ last_active_at: at(-16 * 24 * HOUR) }).eq("id", seeker.id).select("id"));
  ok(await admin.from("auto_apply_settings").upsert({ user_id: scanner.id, enabled: true }).select("user_id"));
  for (const k of KINDS) ok(await admin.from("match_scores").insert({ user_id: scanner.id, job_posting_id: ids[k], score: k === "expired" ? 99 : 92, tier: "excellent", explanation: explanation as never }).select("id"));
}, 120_000);

afterAll(async () => {
  for (const table of ["auto_apply_queue", "applications", "proactive_match_alerts"] as const) ok(await admin.from(table).delete().in("user_id", users).select("user_id"));
  if (extraPostings.length) ok(await admin.from("job_postings").delete().in("id", extraPostings).select("id"));
  ok(await admin.from("job_postings").delete().like("company_name", `Zq ${RUN}%`).select("id"));
  if (orgId) await deleteTestOrgs([orgId]);
  await deleteTestUsers(users);
}, 120_000);

/* ── Feed ── */

type Element = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };
function elements(node: unknown, out: Element[] = []): Element[] {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node as Element);
    elements((node as Element).props.children, out);
  }
  return out;
}

async function feed(params: Record<string, string>) {
  const deferred: Array<() => unknown> = [];
  vi.mocked(after).mockImplementation((task) => void deferred.push(task as () => unknown));
  vi.mocked(headers).mockResolvedValue(new Headers({ host: "talentrah.test" }) as never);
  vi.mocked(createClient).mockImplementation(async () => seeker.client as never);
  vi.mocked(getOptionalUser).mockResolvedValue({ user: { id: seeker.id } } as never);
  vi.mocked(requireUser).mockResolvedValue({ user: { id: seeker.id }, profile: { first_name: "Zq", country: "Nigeria" } } as never);
  const tree = elements(await JobsPage({ searchParams: Promise.resolve(params) }));
  const cards = tree.filter((e) => e.type === JobCard).map((e) => (e.props.job as { id: string }).id);
  const filterBar = tree.find((e) => e.type === FilterBar);
  return { cards, suggestions: JSON.stringify(filterBar?.props.searchIndex ?? null) };
}

describe("the signed-in feed", () => {
  it.each([["Recommended", {}], ["External", { tab: "external" }]])("%s ranks and suggests only live jobs", async (_name, params) => {
    const { cards, suggestions } = await feed(params as Record<string, string>);
    onlyLive(kindsInText(suggestions), "the ranked window (suggestions)");
    expect(kindsOfIds(cards), "no expired card").not.toContain("expired");
  });

  it("Most Recent draws and suggests only live jobs", async () => {
    const { cards, suggestions } = await feed({ tab: "recent" });
    onlyLive(kindsOfIds(cards), "Most Recent's cards");
    onlyLive(kindsInText(suggestions), "Most Recent's board-wide suggestions");
  });
});

/* ── Public pages ── */

describe("landing pages, sitemap, share image and title siblings", () => {
  it("the remote, country and city landing pages and the open-jobs preview", async () => {
    onlyLive(kindsOfIds((await loadRemoteJobs(seeker.client)).jobs.map((j) => j.id)), "/jobs/remote");
    onlyLive(kindsOfIds((await loadCountryRemoteJobs(seeker.client, "nigeria"))!.jobs.map((j) => j.id)), "/jobs/remote/nigeria");
    onlyLive(kindsOfIds((await loadCityJobs(seeker.client, "lagos"))!.jobs.map((j) => j.id)), "/jobs/in/lagos");
    onlyLive(kindsOfIds((await loadOpenJobsPreview(seeker.client, 200)).jobs.map((j) => j.id)), "the open-jobs preview");
  });

  it("the sitemap", async () => {
    vi.mocked(createClient).mockImplementation(async () => seeker.client as never);
    const urls = (await sitemap()).map((e) => e.url).join("\n");
    onlyLive(KINDS.filter((k) => urls.includes(`/jobs/${ids[k]}`)), "sitemap.xml");
  });

  it("the share image says an expired job is no longer open", async () => {
    vi.mocked(createClient).mockImplementation(async () => seeker.client as never);
    const eyebrows: Record<string, unknown> = {};
    for (const k of KINDS) {
      vi.mocked(renderOgCard).mockClear();
      await OgImage({ params: Promise.resolve({ id: ids[k] }) } as never);
      eyebrows[k] = (vi.mocked(renderOgCard).mock.calls[0]?.[0] as { eyebrow?: string })?.eyebrow;
    }
    expect(eyebrows).toEqual({ expired: "No longer open", nodate: "Job opening", future: "Job opening", today: "Job opening" });
  });

  it("an expired sibling no longer counts when a job page builds its title", async () => {
    vi.mocked(createClient).mockImplementation(async () => seeker.client as never);
    const siblings = (await siblingPostingsFor(randomUUID(), COMPANY)).map((s) => s.title);
    onlyLive(KINDS.filter((k) => siblings.includes(title(k))), "title siblings");
  });

  it("the date is read at each request: a job passing its date between two identical reads disappears", async () => {
    const id = await insertPosting({ title: `Zq${RUN} soon`, expires_at: at(4000), expires_at_source: "stated" });
    const read = async () => (await loadRemoteJobs(seeker.client)).jobs.some((j) => j.id === id);
    expect(await read()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect(await read()).toBe(false);
  }, 30_000);
});

/* ── Auto-Apply, Farah, matching, employer, ops ── */

describe("scans and pickers", () => {
  it("the Auto-Apply scan queues only live jobs, though the expired one scores highest", async () => {
    await scanAndQueue(scanner.id);
    const queued = ok(await admin.from("auto_apply_queue").select("job_posting_id").eq("user_id", scanner.id)) as Array<{ job_posting_id: string }>;
    onlyLive(kindsOfIds(queued.map((q) => q.job_posting_id)), "the queue scan");
  });

  it("the Auto-Apply review list and the /jobs banner leave out a queued row whose job has expired", async () => {
    for (const k of KINDS) ok(await admin.from("auto_apply_queue").insert({ user_id: seeker.id, job_posting_id: ids[k], match_score: 92, tier: "excellent", source_type: "external", status: "pending" } as never).select("id"));
    onlyLive(kindsOfIds((await fetchListablePending(seeker.client, seeker.id)).map((x) => x.row.job_posting_id)), "the review list");
  });

  it("Farah's page facts", async () => {
    const facts = await loadPageFacts({ kind: "jobs", supabase: seeker.client, userId: seeker.id, ids: {} });
    onlyLive(kindsInText(JSON.stringify(facts)), "page facts");
  });

  it("the match refresh scores no expired job, and the rescore reads it as not open", async () => {
    const fresh = await makeSeeker("expired-read-refresh");
    only.filter = { table: "resumes", column: "user_id", value: fresh.id };
    await runMatchScoreRefreshJob();
    only.filter = null;
    const scored = ok(await admin.from("match_scores").select("job_posting_id").eq("user_id", fresh.id)) as Array<{ job_posting_id: string }>;
    onlyLive(kindsOfIds(scored.map((s) => s.job_posting_id)), "the refresh job");
    const loaded = await realDeps().loadPostings(KINDS.map((k) => ids[k]));
    onlyLive(kindsOfIds(loaded.filter((p) => p.open).map((p) => p.id)), "the rescore");
  }, 120_000);

  it("the campaign picker", async () => {
    vi.mocked(createClient).mockImplementation(async () => admin as never);
    onlyLive(kindsOfIds((await listPromotableJobs(orgId)).map((j) => j.id), internalIds), "promotable jobs");
  });

  it("the operator's feed screen counts an expired row as not open", async () => {
    const feedRow = (await feedFreshness()).find((f) => f.key === SOURCE);
    expect(feedRow).toMatchObject({ open: LIVE.length });
  });
});

describe("model spend and the employer's review request", () => {
  it("thin-posting enrichment does not spend a call on an expired job", async () => {
    vi.stubEnv("LLM_PROVIDER", "stub");
    vi.mocked(isFeatureEnabled).mockResolvedValueOnce(true);
    // Oldest first is the enrichment order, so these two are reached before anything else in the database.
    const thin = { posted_at: "2001-01-01T00:00:00.000Z", structured_jd: { skills: [], keywords: [] }, description: "A role invented for a test, long enough to read." };
    const dead = await insertPosting({ ...thin, title: `Zq${RUN} thin expired`, expires_at: at(-HOUR), expires_at_source: "stated" });
    const live = await insertPosting({ ...thin, title: `Zq${RUN} thin live`, expires_at: null });
    only.filter = { table: "job_postings", column: "company_name", value: COMPANY };
    await enrichThinPostings(5);
    only.filter = null;
    const attempted = async (id: string) => (ok(await admin.from("job_postings").select("llm_enrichment_attempted_at").eq("id", id).single()) as { llm_enrichment_attempted_at: string | null }).llm_enrichment_attempted_at;
    expect(await attempted(live)).not.toBeNull();
    expect(await attempted(dead)).toBeNull();
    vi.unstubAllEnvs();
  }, 60_000);

  it("Submit for review does nothing for a job past its date", async () => {
    vi.mocked(createClient).mockImplementation(async () => ({ auth: { getUser: async () => ({ data: { user: { id: seeker.id } }, error: null }) }, from: admin.from.bind(admin) }) as never);
    vi.mocked(requireEmployer).mockResolvedValue({ organization: { id: orgId } } as never);
    for (const k of KINDS) await requestJobReviewAction(internalIds[k]);
    const rows = ok(await admin.from("job_postings").select("id, admin_review_requested_at").eq("organization_id", orgId)) as Array<{ id: string; admin_review_requested_at: string | null }>;
    onlyLive(kindsOfIds(rows.filter((r) => r.admin_review_requested_at !== null).map((r) => r.id), internalIds), "review requests");
  });
});

/* ── Emails ── */

describe("the three email senders", () => {
  const mail = () => sent.filter((m) => m.to === seeker.email);
  beforeAll(() => void (only.filter = { table: "email_preferences", column: "user_id", value: seeker.id }));
  afterAll(() => void (only.filter = null));

  it("the weekly digest", async () => {
    sent.length = 0;
    await sendJobMatchDigest();
    expect(mail()).toHaveLength(1);
    onlyLive(kindsInText(mail()[0].text), "digest");
  });

  it("the win-back email", async () => {
    sent.length = 0;
    await sendWinbackEmails();
    expect(mail()).toHaveLength(1);
    expect(kindsInText(mail()[0].text), "win-back").not.toContain("expired");
    expect(kindsInText(mail()[0].text).length).toBeGreaterThan(0);
  });

  it("the exceptional-match alert", async () => {
    sent.length = 0;
    await sendProactiveMatchAlerts(startedAt);
    expect(mail()).toHaveLength(1);
    const found = kindsInText(`${mail()[0].subject}\n${mail()[0].text}`);
    expect(found, "alert").not.toContain("expired");
    expect(found.length).toBe(1);
  });
});

/* ── Ingest and sweep ── */

describe("an import does not reopen a job past its date", () => {
  const LABEL = `expired-read-ingest-${RUN}`;
  const KEY = `schema-org:${LABEL}`;
  const INGEST_COMPANY = `Zq ${RUN} Ingest`;
  const job = (name: string, expiresAt: string | undefined) => ({
    title: `Zq${RUN} ingest ${name}`, companyName: INGEST_COMPANY, description: "A role invented for a test.", structuredJd: { skills: [], keywords: [] }, externalUrl: `https://example.test/${RUN}/${name}`,
    externalSource: KEY, postedAt: new Date().toISOString(), dedupFingerprint: computeDedupFingerprint(INGEST_COMPANY, `Zq${RUN} ingest ${name}`, undefined), expiresAt,
  });
  const rowOf = async (name: string) =>
    ((await admin.from("job_postings").select("id, status, expires_at, closed_at").eq("dedup_fingerprint", job(name, undefined).dedupFingerprint).maybeSingle()).data ?? null) as
      | { id: string; status: string; expires_at: string | null; closed_at: string | null }
      | null;
  const seed = (name: string, over: Record<string, unknown>) =>
    insertPosting({ title: job(name, undefined).title, company_name: INGEST_COMPANY, external_source: KEY, dedup_fingerprint: job(name, undefined).dedupFingerprint, ...over });
  const run = async (jobs: unknown[]) => {
    (JOB_SOURCES as unknown[]).splice(0, (JOB_SOURCES as unknown[]).length, { source: "schema-org", url: "https://jobs.example.test/list", label: LABEL });
    vi.mocked(fetchSchemaOrgJobs).mockResolvedValue({ jobs, skipped: [] } as never);
    return (await ingestAllSources())[0];
  };
  const longAgo = at(-10 * 24 * HOUR);

  it("never inserts or reopens a past-dated job, closes an open one, and reopens only for a later date or none", async () => {
    await seed("was-open", { expires_at: null });
    await seed("stays-closed", { status: "closed", closed_at: longAgo, expires_at: at(-11 * 24 * HOUR), expires_at_source: "stated" });
    await seed("extended", { status: "closed", closed_at: longAgo, expires_at: at(-11 * 24 * HOUR), expires_at_source: "stated" });
    const applied = await seed("applied", { expires_at: null });
    ok(await admin.from("applications").insert({ user_id: seeker.id, job_posting_id: applied, stage: "applied" } as never).select("id"));
    const past = at(-2 * HOUR);
    const later = at(5 * 24 * HOUR);

    const result = await run([job("new-past", past), job("was-open", past), job("stays-closed", past), job("applied", past), job("extended", later), job("new-future", later), job("new-today", endOfToday), job("new-nodate", undefined)]);

    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ fetched: 8, upserted: 4, closed: 2, pastDate: 4 });
    expect(await rowOf("new-past"), "a past-dated job is not inserted").toBeNull();
    const wasOpen = (await rowOf("was-open"))!;
    expect(wasOpen.status).toBe("closed");
    expect(Date.parse(wasOpen.expires_at!)).toBe(Date.parse(past));
    expect(wasOpen.closed_at).not.toBeNull();
    const closed = (await rowOf("stays-closed"))!;
    expect(closed.status).toBe("closed");
    expect(Date.parse(closed.closed_at!), "closed_at does not move, so deletion timing does not").toBe(Date.parse(longAgo));
    expect((await rowOf("extended"))!.status).toBe("open");
    for (const name of ["new-future", "new-today", "new-nodate"]) expect((await rowOf(name))!.status, name).toBe("open");
    expect((await rowOf("applied"))!.status, "a row an application points at is closed, not removed").toBe("closed");
    expect((await admin.from("applications").select("id").eq("job_posting_id", applied)).data).toHaveLength(1);
  }, 120_000);
});

describe("the sweep and external rows past their date", () => {
  it("closes at the exact instant and not a millisecond before; a date ahead or no date stays open", async () => {
    const instant = new Date(Date.now() - HOUR).toISOString();
    const due = await insertPosting({ expires_at: instant, expires_at_source: "stated" });
    const statusOf = async (id: string) => (ok(await admin.from("job_postings").select("status").eq("id", id).single()) as { status: string }).status;
    only.filter = { table: "job_postings", column: "external_source", value: SOURCE };
    await closeStaleExternalPostings(new Date(Date.parse(instant) - 1));
    expect(await statusOf(due)).toBe("open");
    await closeStaleExternalPostings(new Date(instant));
    expect(await statusOf(due)).toBe("closed");
    only.filter = null;
    for (const k of LIVE) expect(await statusOf(ids[k]), k).toBe("open");
  });
});
