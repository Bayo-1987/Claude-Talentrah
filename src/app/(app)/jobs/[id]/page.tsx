import { JsonLd } from "@/components/seo/json-ld";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { getOptionalUser } from "@/lib/auth/require-user";
import { buildJobPostingJsonLd } from "@/lib/seo/job-posting-jsonld";
import { stripRedundantJobHeader } from "@/lib/seo/job-description-snippet";
import { stripMarkdownToPlainText } from "@/lib/jobs/extract-jd";
import { effectiveStatus, isOpen } from "@/lib/jobs/posting-open";
import { acceptsApplications, jobPostingStatusMessage } from "@/lib/jobs/posting-status-message";
import { failPage, JOB_PAGE_READ_LIMIT_MS, jobForRequest, logFailedRead, siblingPostingsFor, supersededTargetFor } from "./job-for-request";
import { isJobId } from "@/lib/jobs/job-id";
import { buildJobPageTitle } from "@/lib/seo/job-page-title";
import { BorderedCard, Button, EyebrowLabel, MatchTierBadge, buttonClasses } from "@/components/ui";
import { dedupeMetaParts } from "@/components/jobs/job-card";
import { FarahJobMenu } from "@/components/jobs/farah-job-menu";
import { ScreeningGateApply } from "@/components/jobs/screening-gate-apply";
import { fetchStoredSubmission } from "@/lib/jobs/application-submission";
import { storedSentNote } from "@/lib/jobs/screening-gate-copy";
import { renderJobDescriptionMarkdown } from "@/lib/farah/render-markdown";
import { assessmentExerciseFileUrl } from "@/lib/employer/assessment-document";
import { getCompanyInitials } from "@/lib/jobs/company-initials";
import { postingAgeLine } from "@/lib/jobs/freshness";
import { ClosingNotice } from "@/components/jobs/closing-notice";
import { JOB_PAGE_ACTIONS_CLASS } from "@/lib/jobs/action-row-classes";
import { formatSalary } from "@/lib/jobs/format-salary";
import { relevantJobLandingLinks } from "@/lib/seo/landing-page-links";
import { cachedJobLandingLinks } from "@/lib/seo/public-jobs-cache";
import { skillsOf } from "@/lib/jobs/skill-facet";
import { computeAndStoreMatchScores } from "@/lib/matching/compute-and-store";
import { MatchBreakdown } from "@/components/jobs/match-breakdown";
import { PostingSkills } from "@/components/jobs/posting-skills";
import { EMPTY_RESUME } from "@/lib/resume/types";
import type { StructuredResume } from "@/lib/resume/types";
import {
  toggleSaveAction,
  applyInAppAction,
  markAppliedExternallyAction,
} from "@/lib/applications/actions";
import { logCountryDefaultEvent, type CountryState } from "@/lib/jobs/country-events";
import { bannerIsEligibleToRender, bannerPublicUrl } from "@/lib/employer/banner";
import { isLinkOutPosting, provenanceLabel } from "@/lib/jobs/link-out";
import { normaliseApplyEmail } from "@/lib/jobs/apply-email";
import { postingApplyEmail, postingApplyLinkHost } from "@/lib/jobs/posting-apply-email";
import { ApplyByEmailLink, ApplyByEmailNote } from "@/components/jobs/apply-by-email";
import { ApplyOnCompanySite } from "@/components/jobs/apply-on-company-site";

const WORK_TYPE_LABEL: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
};

const SENIORITY_LABEL: Record<string, string> = {
  entry: "Entry",
  mid: "Mid-level",
  senior: "Senior",
  lead: "Lead",
  executive: "Executive",
};

const EMPLOYMENT_LABEL: Record<string, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  internship: "Internship",
};

/** For something the page can be drawn without: after the read limit, draw it without. */
async function orDoWithout<T>(read: string, value: Promise<T>, without: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      logFailedRead(read, { code: "timeout" });
      resolve(without);
    }, JOB_PAGE_READ_LIMIT_MS);
  });
  try {
    return await Promise.race([value, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Not a UUID: nothing to look up (production, 20 Nov: `<uuid>&quot` made 16 refused database calls from four loads).
  if (!isJobId(id)) notFound();
  const { data } = await jobForRequest(id);

  if (!data) {
    // 0202: a duplicate we stopped listing keeps a working link — a permanent redirect to the row that replaced it.
    // Resolved HERE, in generateMetadata, because that is what runs before the response starts: a redirect thrown from
    // the page body would arrive after headers are sent.
    const target = await supersededTargetFor(id);
    if (target) permanentRedirect(`/jobs/${target}`);
    notFound();
  }

  const title = buildJobPageTitle(data, await siblingPostingsFor(id, data.company_name));

  /*
   * A description built from the posting, not a placeholder.
   *
   * This is not only a search-result snippet: it is what WhatsApp, Slack and
   * X render when someone shares the link, and sharing a job is a normal thing
   * to do here. Without it those unfurls fell back to the site-wide sentence,
   * so every shared job looked identical.
   *
   * Shape: role at company, where, then the opening of the JD itself. Cut on a
   * WORD boundary at ~155 characters — around where Google truncates, and a
   * mid-word cut reads as broken rather than as elided.
   *
   * `stripMarkdownToPlainText` (extract-jd.ts) runs FIRST, on the RAW
   * description, before whitespace is collapsed — a job description is
   * markdown-formatted text (the same `**bold**`/`- bullet` grammar the
   * WYSIWYG editor, send-367/368/369, writes and reads), and a `<meta
   * name="description">`/JSON-LD `description` are read as plain text by
   * everything that consumes them (Google's snippet, WhatsApp/Slack/X link
   * unfurls) — none of them render markdown, so the literal syntax
   * characters must be gone before either surface ever sees this string.
   * Order matters here and is not arbitrary: `stripMarkdownToPlainText`'s
   * own bullet-marker strip is `^-[ \t]+` with the multiline flag, anchored
   * to the START OF EACH LINE in the ORIGINAL text — collapsing whitespace
   * (which turns every newline into a single space) first would leave only
   * the very first line's leading "- " reachable by that anchor, silently
   * leaking every other bullet's own leading dash through untouched.
   * Confirmed directly against this exact posting's real content, which has
   * more than one bulleted section. `stripRedundantJobHeader` runs LAST,
   * after both markdown and whitespace are gone, because a handful of raw
   * postings open their own description with a "Job Title: X / Type: Y /
   * Location: Z" header that just restates `lead` above — see that
   * function's own header for the real, measured extent of this (4 of 704
   * open postings, two employers, not a per-source formatting quirk).
   * Running markdown-strip first doesn't break that function's own leading-
   * `**`-tolerant matching — its regexes match a leading `**` when present
   * and equally match none, so there's simply nothing left for that part of
   * the pattern to match once this has already removed it.
   */
  const lead = [
    `${data.title} at ${data.company_name}`,
    data.location?.split(";")[0]?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
  const body = stripRedundantJobHeader(
    stripMarkdownToPlainText(data.description ?? "").replace(/\s+/g, " ").trim(),
  );
  const room = 155 - lead.length - 2;
  const snippet =
    body.length > room ? `${body.slice(0, Math.max(0, room)).replace(/\s+\S*$/, "")}…` : body;
  const description = snippet ? `${lead}. ${snippet}` : lead;

  return {
    title,
    description,
    alternates: { canonical: `/jobs/${id}` },
    /*
       NO `images` KEY HERE, AND THAT IS THE POINT — it is what lets the
       sibling opengraph-image.tsx supply the card instead.

       This block used to restate `images: [SHARE_IMAGE_META]`, because Next
       REPLACES the parent openGraph object when a child declares one and
       omitting it left shared job links with no image at all. The file
       convention changes the rule rather than the reasoning: Next merges a
       file-based image in ONLY when this level does not declare `openGraph`
       .images itself (mergeStaticMetadata in next/dist/lib/metadata/
       resolve-metadata.js checks `hasOwnProperty('images')` on both openGraph
       and twitter). So restating the static mark here would not "also" set
       the mark — it would silently WIN, and opengraph-image.tsx would render
       for nobody. Same for twitter.images below, which is likewise absent.

       The image is still guaranteed: it now comes from the colocated
       opengraph-image.tsx, which cannot be forgotten the way a restated key
       could be, because it IS the file.
    */
    openGraph: {
      title,
      description,
      type: "article",
      url: `/jobs/${id}`,
    },
    /*
       `summary_large_image` for THIS page family only. The site-wide default
       stays `summary` (layout.tsx, pageMetadata) because the default share
       image is the square 512 mark and a wide card centre-crops a square into
       a sliver — see SHARE_IMAGE in lib/seo/site.ts. That reasoning is about
       the SHAPE, and this route's shape is now 1200x630, which is exactly
       what the large card wants.
    */
    twitter: { card: "summary_large_image" as const, title, description },
  };
}

/**
 * One posting, in full.
 *
 * There was no route for this at all: the feed truncated every description at
 * 280 characters and the card title was not a link, so the only way to read a
 * job was to leave for the source site — which for an internal posting does
 * not exist.
 *
 * READ THROUGH THE USER'S OWN CLIENT, never the service role. RLS is what
 * decides whether this posting is visible: an unverified company's listing
 * (0027), and a removed one (0056), are both invisible here for the same
 * reason they are invisible in the feed. A detail page that fetched with
 * elevated credentials would be a way around the gate that the feed respects,
 * and `notFound()` is the right answer for both "no such job" and "not yours
 * to see" — distinguishing them would itself leak.
 */
export default async function JobDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ applyLink?: string }> }) {
  const { id } = await params;
  // Same guard as generateMetadata, first of all: a bad id is a 404 before the session, the job, the redirect lookup or any other call.
  if (!isJobId(id)) notFound();
  // PR-E4: the redirect behind "Apply on company site" lands here with ?applyLink=recheck-failed when it could not re-check the link; the page then says so in plain words instead of a bare 404.
  const { applyLink } = await searchParams;
  /*
   * OPTIONAL user — this page is public, and that is the whole point.
   *
   * It carries JobPosting structured data, and while it required a session
   * Googlebot was answered with a 302 to /login, so not one posting was ever
   * eligible for Google for Jobs. A signed-out visitor now reads the full
   * posting; every action on it still needs an account (see the CTA below).
   */
  const session = await getOptionalUser();
  const user = session?.user ?? null;
  /*
   * Same 30-day-floor row generateMetadata already fetched above — this call
   * hits the request-scoped cache() rather than re-querying. `job` is `null`
   * only if generateMetadata's own notFound() somehow didn't short-circuit
   * the render (it always should); kept below as a defensive fallback, not
   * the primary gate.
   */
  const { supabase, data: job } = await jobForRequest(id);

  /*
   * 0202. The page body and generateMetadata run CONCURRENTLY and whichever throws first decides the response, so the
   * redirect must be decided here too, before this body goes on to issue its other queries and reaches the notFound()
   * below. Measured on a built server: with only the generateMetadata check, a superseded id answered 404, because this
   * body's notFound() won the race.
   */
  if (!job) {
    const target = await supersededTargetFor(id);
    if (target) permanentRedirect(`/jobs/${target}`);
    notFound();
  }

  // Backlink to whichever SEO landing pages (src/lib/seo/landing-pages.ts)
  // THIS job actually belongs to, and only while each was live within the last 10 minutes —
  // "explore more" closes the loop the landing pages open, without ever
  // linking to a category that would 404. Started here, beside the reads below, so that waiting for it never adds to theirs.
  const landingLinksRead = orDoWithout("category counts", relevantJobLandingLinks(cachedJobLandingLinks, job), []);

  const isExternal = isLinkOutPosting(job);
  // An employer's own posting that takes applications by email (PR-E2b): no company link by construction, so it is its own branch below, ahead of the link-out one, and never offers the in-app Apply, the screening form or the resume check.
  const internalApplyEmail = isExternal ? null : postingApplyEmail(job);
  // An employer's own posting that sends applications to their career site (PR-E4): read as a KIND and a HOST only (the address is selectable by no API role); the button goes to /jobs/{id}/go, which re-checks the link.
  const internalApplyLink = isExternal ? null : postingApplyLinkHost(job);

  // Skipped entirely when signed out rather than run and discarded: owner-scoped by RLS, so it would return nothing anyway.
  const applicationRead = Promise.resolve(
    user
      ? supabase
          .from("applications")
          .select("id, stage")
          .eq("user_id", user.id)
          .eq("job_posting_id", id)
          .maybeSingle()
      : { data: null, error: null },
  );
  /*
   * The screening questions, the assessment and its files are read only where the page can use them: a signed-in reader of an
   * employer's own posting. An outside job carries none (their write policies require an internal posting) and a signed-out
   * reader is shown none. Where the posting takes applications by email or on the company's site, they are still read for a
   * reader who has an application, because "Submitted with" on an application made here earlier comes from them.
   */
  const readsApplicationForm: Promise<boolean> =
    !user || isExternal
      ? Promise.resolve(false)
      : !internalApplyEmail && !internalApplyLink
        ? Promise.resolve(true)
        : applicationRead.then((r) => !!r.data);

  const [baseResumeResult, applicationResult, screeningQuestionsResult, assessmentResult] = await Promise.all([
    /*
     * Skipped entirely when signed out rather than run and discarded. Both are
     * owner-scoped by RLS so they would return nothing anyway, but issuing two
     * pointless round trips on the page most likely to be hit by a crawler is
     * the kind of cost that only shows up under load.
     */
    user
      ? supabase
          .from("resumes")
          .select("structured_content")
          .eq("user_id", user.id)
          .eq("is_base", true)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    applicationRead,
    // send-327 — publicly readable (same RLS shape as job_postings itself, 0171). One job's worth of rows, at most 5.
    readsApplicationForm.then(async (read) =>
      read
        ? await supabase
            .from("job_posting_screening_questions")
            .select("id, question_text, question_type, required")
            .eq("job_posting_id", id)
            .order("sort_order", { ascending: true })
        : { data: null, error: null },
    ),
    // send-346 v2 — publicly readable, the same shape. At most one row.
    readsApplicationForm.then(async (read) =>
      read
        ? await supabase
            .from("job_posting_assessments")
            .select("id, title, instructions, exercise_link, required")
            .eq("job_posting_id", id)
            .maybeSingle()
        : { data: null, error: null },
    ),
  ]);
  const { data: baseResume, error: baseResumeError } = baseResumeResult;
  const { data: application } = applicationResult;
  const screeningQuestions = screeningQuestionsResult.data ?? [];
  const assessmentRow = assessmentResult.data ?? null;

  // send-364 — up to MAX_ASSESSMENT_FILES rows now, not one column. Depends
  // on assessmentRow.id, so it can't join the Promise.all above; only run
  // when an assessment actually exists. Also publicly readable, same shape.
  const { data: assessmentFileRows, error: assessmentFilesError } = assessmentRow
    ? await supabase
        .from("job_posting_assessment_files")
        .select("file_path, original_filename")
        .eq("job_posting_assessment_id", assessmentRow.id)
        .order("created_at", { ascending: true })
    : { data: null, error: null };
  if (baseResumeError) logFailedRead("base resume", baseResumeError);
  if (applicationResult.error) logFailedRead("application", applicationResult.error);

  if (!job) notFound();

  /*
   * Stage 12 instrumentation. This page carries no `?country=` of its own (a feed card's title link has no query string) and no country is ever applied by default,
   * so there is no country in play here: "none".
   */
  const detailCountryState: CountryState = "none";
  // The log write and the landing-link wait run together instead of one after the other.
  const [, landingLinks] = await Promise.all([
    user
      ? logCountryDefaultEvent({
          userId: user.id,
          eventType: "detail_view",
          countryState: detailCountryState,
          jobPostingId: job.id,
        })
      : Promise.resolve(),
    landingLinksRead,
  ]);

  /*
   * Same fallback rule as the feed: an empty resume only when there genuinely
   * is not one. A query ERROR scored against EMPTY_RESUME would look identical
   * to "no resume yet" while actually meaning something is broken — the exact
   * shape of QA audit bug #1.
   */
  const resume =
    (!baseResumeError ? (baseResume?.structured_content as StructuredResume | null) : null) ??
    EMPTY_RESUME;

  /*
   * One job through the same function the feed uses, so the number here and
   * the number on the card cannot drift apart.
   *
   * NOT RUN FOR A SIGNED-OUT READER, and not merely because there is no resume
   * to score: `computeAndStoreMatchScores` WRITES to match_scores through the
   * service role. Calling it for an anonymous visitor would mean a crawler
   * generating rows in a per-user cache, which is both meaningless and a way
   * for an unauthenticated request to cause database writes.
   */
  const scored = user
    ? (await computeAndStoreMatchScores(supabase, user.id, resume, [job]))[0]
    : null;

  // Apply mode and provenance are different questions (src/lib/jobs/link-out.ts): an imported posting is applied for on the employer's own site (link-out) but is not "sourced externally".
  const provenance = provenanceLabel(job);
  // The address a link-out posting can be applied to by email, or null (none stored, or not one plain address). Shown only in the signed-in link-out branch below; the signed-out view is unchanged.
  const applyEmail = isExternal ? normaliseApplyEmail(job.apply_email) : null;
  // Mirrors the feed's own `hasBaseResume` shape exactly (jobs/(feed)/page.tsx)
  // so the two surfaces can never disagree about whether this signed-in user
  // has a resume to apply with. `null` only for a signed-out reader, who
  // never reaches the apply controls below anyway.
  const hasBaseResume = user ? !baseResumeError && !!baseResume : null;
  const stage = application?.stage ?? null;
  const isSaved = stage === "saved";
  // CLOSED-JOB-APPLY: a closed, removed or past-date posting keeps its status line, the "Applied" mark and the removal of a save, and offers no way to apply.
  const canApply = acceptsApplications(job);
  const statusNow = effectiveStatus(job);
  const alreadyApplied =
    stage === "applied" || stage === "interviewing" || stage === "offer" || stage === "hired";

  /*
   * The screening questions and the assessment decide WHICH apply control the in-app branch below shows. Not knowing them, the page
   * would offer the plain Apply button, and the apply action takes an application with no answers: so it fails instead. Where no
   * in-app apply is offered (signed out, closed, applied, applied for elsewhere, no resume yet) the page does not need them.
   */
  const offersInAppApply = !!user && canApply && !alreadyApplied && !isExternal && !internalApplyEmail && !internalApplyLink && !!hasBaseResume;
  for (const [read, error] of [
    ["screening questions", screeningQuestionsResult.error],
    ["assessment", assessmentResult.error],
    ["assessment files", assessmentFilesError],
  ] as const) {
    if (!error) continue;
    if (offersInAppApply) failPage(read, error);
    logFailedRead(read, error);
  }

  /*
   * JobPosting structured data — the thing that makes this posting eligible
   * for Google for Jobs at all.
   *
   * Null when the posting cannot satisfy Google's REQUIRED set (most often a
   * location naming no country), and nothing is rendered in that case.
   * Re-measured 2026-09-18 against production directly (not assumed from
   * this stale count, which was last true at 155 live postings): 558 of 704
   * open postings qualify (79.3%). `loc.unresolved` (a place with no country,
   * e.g. a bare "Lagos") is the single largest rejection reason (84 of the
   * 146 rejected), concentrated in `greenhouse` (60) and the standalone
   * per-company `workable` boards (22) — an upstream location-format gap in
   * those specific sources, not a schema problem. The next largest,
   * `loc.no_usable_location` (61 — no location text at all, or a bare
   * "Remote" naming no country) spreads across most of the `schema-org`
   * Workable search-page sources instead. Emitting partial markup would
   * trade "not eligible" for "eligible and erroring in Search Console", which
   * is worse because it looks fine on the page.
   *
   * Rendered for signed-in readers too. It costs one script tag, and gating it
   * on being signed out would mean the markup a crawler sees is not the markup
   * a human's browser sees — which is cloaking, and is penalised as such.
   */
  const jsonLd = buildJobPostingJsonLd(job);

  // send-346 v2 — resolved here, once, the same "never trust the raw
  // column past this point" discipline bannerUrl already applies just
  // below: ScreeningGateApply only ever sees already-checked public URLs,
  // never a raw file_path. send-364 widened this from one file to a list —
  // a file whose path fails validation (organizationId.jobPostingId
  // mismatch) is dropped from the list entirely rather than rendered with
  // a broken link.
  const assessment = assessmentRow
    ? {
        title: assessmentRow.title,
        instructions: assessmentRow.instructions,
        exerciseFiles: (assessmentFileRows ?? [])
          .map((row) => {
            const url = assessmentExerciseFileUrl({
              supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
              filePath: row.file_path,
              organizationId: job.organization_id ?? "",
              jobPostingId: job.id,
            });
            return url ? { url, name: row.original_filename } : null;
          })
          .filter((f): f is { url: string; name: string } => f !== null),
        exerciseLink: assessmentRow.exercise_link,
        required: assessmentRow.required,
      }
    : null;

  /*
   * What the application went with, read from what was STORED (the candidate's own submission row and its stored
   * files, readable under RLS), never from what the browser believes it sent: "Submitted with cv.pdf" or "Submitted
   * without an attachment". Nothing is claimed when the application has no assessment submission.
   */
  const sentNote =
    alreadyApplied && assessment && application?.id
      ? storedSentNote(await fetchStoredSubmission(supabase, application.id))
      : null;

  // The feed's own parser, not a second reading of structured_jd — it already
  // tolerates a missing key, a non-array, and non-string members.
  const skills = skillsOf(job);

  /*
   * dedupeMetaParts, not a second `.filter(Boolean)` — this file used to
   * build its own independent array here, so the "Remote · Remote · Senior"
   * collision PR #244 fixed on the feed card shipped right back on this
   * page: `job.location === "Remote"` and `WORK_TYPE_LABEL.remote ===
   * "Remote"` collide the same way regardless of which file builds the
   * array. See job-card.tsx's own comment on dedupeMetaParts for the full
   * story; tests/jobs/job-card-meta.test.ts pins this page's own field
   * combination, not just the card's.
   */
  const meta = dedupeMetaParts([
    job.location,
    job.work_type ? WORK_TYPE_LABEL[job.work_type] : null,
    job.seniority ? SENIORITY_LABEL[job.seniority] : null,
    job.employment_type ? EMPLOYMENT_LABEL[job.employment_type] : null,
    job.years_experience_min ? `${job.years_experience_min}+ years` : null,
  ]);
  // Its own line, not folded into `meta`: a salary is the one line here a
  // seeker scans for first, and burying it in a middot-joined string of
  // location/seniority/experience would be the wrong hierarchy for the
  // single most decision-relevant fact on the page.
  const salary = formatSalary(job);

  /*
   * ── THE BANNER IS GATED ON THE ORGANISATION, NOT ON READABILITY ─────────
   *
   * `verified`, deliberately, and NOT "can this visitor see the posting" —
   * since 0107 those are different questions. An unlisted posting is publicly
   * readable by direct link while its organisation is unverified, and a direct
   * link is precisely the leak this gate exists for: an employer mid-review
   * must not be able to dress an unapproved posting up as a legitimate one
   * somewhere it escapes to.
   *
   * So an unlisted posting shows no banner. The posting itself still renders —
   * that is the private-link feature working — but the marketing artwork is
   * the part that would lend it unearned credibility, and it waits for
   * verification.
   *
   * EXTENDED (send-136) for the per-job admin-approval path (0119/0127, Path
   * 3): a posting individually approved by an admin is publicly legitimate
   * on its own terms, independent of whether its organisation is verified —
   * the same reasoning 0119 already applied to the posting's own visibility,
   * now applied to its banner too, because it is the same underlying
   * question rather than a second one bolted on. `bannerIsEligibleToRender`
   * (banner.ts) is the one place that ORs the two routes together.
   *
   * `bannerPublicUrl` then refuses anything not shaped `<this org>/<uuid>.<ext>`,
   * which is what makes an employer-supplied `banner_path` harmless — see its
   * own comment for why that check lives there rather than in a column grant.
   */
  const bannerUrl = bannerIsEligibleToRender({
    organizationVerified: !!job.organizations?.verified,
    adminReviewDecision: job.admin_review_decision,
  })
    ? bannerPublicUrl({
        supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
        bannerPath: job.banner_path,
        organizationId: job.organization_id,
      })
    : null;

  return (
    <div className="flex max-w-[760px] flex-col gap-6">
      <JsonLd data={jsonLd} />
      <Link
        href="/jobs"
        className="inline-flex min-h-10 min-w-10 items-center self-start text-[13px] font-semibold text-ink-soft no-underline hover:text-rust"
      >
        ← Back to jobs
      </Link>

      {bannerUrl && (
        /*
         * Bordered box, no radius, no shadow — the design system's standard
         * treatment. The one shadow it allows is the landing hero's input box
         * and nothing else gets one.
         *
         * Fixed 4:1 with object-cover so the page always gets a header strip:
         * uploads are accepted between 3:1 and 5:1, and cropping to a
         * predictable band is what keeps this from becoming an arbitrary hero
         * image dropped into an Editorial layout.
         *
         * eslint-disable-next-line @next/next/no-img-element — next/image
         * would proxy this through the optimizer, which on this plan means
         * paying transform cost for an image already served from a CDN at the
         * one size it is ever displayed. A plain img is the cheaper, simpler
         * thing here.
         */
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={bannerUrl}
          alt=""
          width={1600}
          height={400}
          className="aspect-[4/1] w-full border-[1.5px] border-ink object-cover"
          /* Decorative: the company name and title are already the heading
             directly below, so announcing it again would be noise. */
          aria-hidden="true"
        />
      )}

      <div className="flex items-start gap-4">
        <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center bg-ink font-display text-[19px] font-bold text-paper">
          {getCompanyInitials(job.company_name)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <h1 className="text-[28px] leading-[1.2]">{job.title}</h1>
            {scored && (
              <MatchTierBadge
                score={scored.score}
                explanation={scored.explanation}
                className="flex-shrink-0"
              />
            )}
          </div>
          <p className="mt-1 text-[15px] text-ink-soft">{job.company_name}</p>
          {salary && <p className="mt-1.5 text-[15px] font-semibold text-ink">{salary}</p>}
          {meta.length > 0 && (
            <p className="mt-0.5 text-[13.5px] text-ink-soft">{meta.join(" · ")}</p>
          )}
        </div>
      </div>

      {/* Stage 8, display-only step — see match-breakdown.tsx's own header. Same explanation the card's badge is computed from, not a second score. */}
      {scored && (
        <>
          <MatchBreakdown explanation={scored.explanation} showRoleFit />
          <Link
            href="/how-match-scores-work"
            className="inline-flex min-h-10 w-fit items-center font-body text-[12.5px] font-semibold text-ink-soft underline underline-offset-2 hover:text-rust"
          >
            How match scores work
          </Link>
        </>
      )}

      <div className="flex flex-col gap-1 border-y border-line py-3">
        <span className="text-[12.5px] text-ink-soft">
          {postingAgeLine(job)}
          {provenance && ` · ${provenance}`}
        </span>
        <ClosingNotice job={job} />
        {/*
          send-447 — "no longer open" is false for a draft an org member is
          previewing through their own RLS access: it was never open to
          begin with, so "no longer" claims a history that didn't happen.
          jobPostingStatusMessage branches on the actual status rather than
          one string for every non-open state, the same way the badge
          treatment elsewhere in this codebase (posted-job-row.tsx) gives
          draft/closed/removed each their own copy instead of a shared
          "not available" catch-all — extracted to a pure function so this
          mapping is directly testable, the same reason getJobShareVisibility
          is one.
        */}
        {jobPostingStatusMessage(statusNow) && (
          <span className="text-[12.5px] font-semibold text-amber">
            {jobPostingStatusMessage(statusNow)}
          </span>
        )}
      </div>

      {applyLink === "recheck-failed" && canApply && (
        <p role="status" className="text-[13px] font-semibold text-amber">
          {"That company's careers link isn't available right now."} Try again later, or ask the company how to apply.
        </p>
      )}
      <div data-farah-avoid="true" className={JOB_PAGE_ACTIONS_CLASS}>
        {!user ? (
          <>
        {/*
          SIGNED OUT: read everything, act on nothing.
          
          The posting above is complete — that is deliberate, and it is what
          makes the page worth indexing. What needs an account is doing
          something with it: saving, applying, tailoring. Each of those writes
          a row owned by a user, so there is nothing to degrade gracefully to.

          One CTA rather than three disabled buttons. Three greyed controls
          would say "you are missing out" three times; one says what to do.

          `redirectTo` carries them back HERE after signing up, using the same
          param /signup already reads through `safeRedirectTo`. Without it the
          person who arrived from a search result for one specific job lands on
          the feed and has to find it again — the exact loss requireUser's own
          return-trip suffix was added to stop.

          "Create a free account" verbatim: CLAUDE.md fixes one term per
          concept and rules out "sign up" / "sign in" in body copy.
        */}
        {/*
          Not offered on a closed posting. "Create a free account to apply" on
          a role that is filled is a promise the product cannot keep, and the
          signed-out view is the one most likely to arrive from a search
          result months later. The amber "no longer open" notice below still
          renders, so the page explains itself rather than going blank.
        */}
        {isOpen(job) && (
          <Link
            href={`/signup?redirectTo=${encodeURIComponent(`/jobs/${job.id}`)}`}
            className={buttonClasses("primary", "sm", "no-underline")}
          >
            Create a free account to apply
          </Link>
        )}
        {canApply && (
          <>
          {isExternal && job.external_url && (
            <a
              href={job.external_url}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClasses("secondary", "sm", "no-underline")}
            >
              View on company site
            </a>
          )}
          </>
        )}
          </>
        ) : (
          <>
        {/* Save and every form of Apply, marked so the feedback card never opens by itself on top of them (lib/feedback-card/placement.ts). `contents`: no box, the row lays out as before. */}
        <div className="contents" data-apply-or-save="">
        {(canApply || isSaved) && (
          <form action={toggleSaveAction.bind(null, job.id)}>
            <button type="submit" className={buttonClasses("secondary", "sm")}>
              {isSaved ? "Saved — remove" : "Save"}
            </button>
          </form>
        )}

        {alreadyApplied ? (
          <>
            <span className="inline-flex min-h-10 items-center text-[13.5px] font-semibold text-green">
              Applied
            </span>
            {sentNote && (
              <span role="status" className="inline-flex min-h-10 items-center text-[13px] text-ink-soft">
                {sentNote}
              </span>
            )}
          </>
        ) : !canApply ? (
          null
        ) : isExternal ? (
          <>
            {job.external_url && (
              <a
                href={job.external_url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClasses("primary", "sm", "no-underline")}
              >
                Apply on company site
              </a>
            )}
            {applyEmail && <ApplyByEmailLink address={applyEmail} title={job.title} variant="page" secondary={!!job.external_url} />}
            <form action={markAppliedExternallyAction.bind(null, job.id, detailCountryState)}>
              <button type="submit" className={buttonClasses("text", "sm")}>
                Mark as applied
              </button>
            </form>
            {applyEmail && <ApplyByEmailNote />}
          </>
        ) : internalApplyEmail ? (
          <>
            <ApplyByEmailLink address={internalApplyEmail} title={job.title} variant="page" />
            <form action={markAppliedExternallyAction.bind(null, job.id, detailCountryState)}>
              <button type="submit" className={buttonClasses("text", "sm")}>
                Mark as applied
              </button>
            </form>
            <ApplyByEmailNote />
          </>
        ) : internalApplyLink ? (
          <>
            <ApplyOnCompanySite jobId={job.id} host={internalApplyLink} variant="page" />
            <form action={markAppliedExternallyAction.bind(null, job.id, detailCountryState)}>
              <button type="submit" className={buttonClasses("text", "sm")}>
                Mark as applied
              </button>
            </form>
          </>
        ) : !hasBaseResume ? (
          /*
           * Checked BEFORE the screening-questions branch on purpose — a
           * resume-less user filling out a whole self-assessment for an
           * application the recruiter still can't act on is worse than
           * never seeing the questions at all. Same gate and same
           * reasoning as job-card.tsx's own comment: `performInAppApply`
           * treats a missing resume as legitimate (`resume_id: null`),
           * which is correct once someone commits to applying, but nothing
           * upstream stopped the click. `/resume-builder`, not
           * `/onboarding` — see job-card.tsx's comment for why `/onboarding`
           * is a dead end for exactly the user this gate is for (anyone
           * with `onboarding_skipped_at` set bounces straight back out).
           */
          <Link
            href="/resume-builder"
            className={buttonClasses("primary", "sm", "no-underline")}
          >
            Add a resume to apply
          </Link>
        ) : screeningQuestions.length > 0 || assessment ? (
          // send-327 / send-346 v2 — the self-assessment gate, whenever the
          // posting has screening questions OR an assessment (or both). See
          // ScreeningGateApply's own header for why a job with neither
          // keeps today's exact one-click form instead.
          <ScreeningGateApply
            jobId={job.id}
            countryState={detailCountryState}
            questions={screeningQuestions.map((q) => ({
              id: q.id,
              questionText: q.question_text,
              questionType: q.question_type as "yes_no" | "min_number" | "free_text",
              required: q.required,
            }))}
            assessment={assessment}
          />
        ) : (
          <form action={applyInAppAction.bind(null, job.id, detailCountryState)}>
            <Button size="sm" type="submit">
              Apply
            </Button>
          </form>
        )}
        </div>

        <Link href={`/tailor?jobId=${job.id}`} className={buttonClasses("text", "sm", "no-underline")}>
          Tailor my resume for this
        </Link>
        {/*
          Never wired to this page before now (send-185) — FarahJobMenu was
          built and tested only against job-card.tsx's own row, so the
          highest-intent place to ask about a job (full JD already in view,
          arrived here straight from a search result or a shared link) had
          no path to it at all. Same component, same trigger, just placed
          where it had been missing.
        */}
        <FarahJobMenu jobId={job.id} jobTitle={job.title} companyName={job.company_name} />
          </>
        )}
      </div>

      {skills.length > 0 && (
        <BorderedCard className="p-5">
          <PostingSkills skills={skills} title={job.title} />
        </BorderedCard>
      )}

      <div className="flex flex-col gap-3">
        <EyebrowLabel size="sm">Full description</EyebrowLabel>
        {/*
          The whole thing, not a re-truncation of the feed's 280-character
          slice — that's what this page exists to undo.

          Rendered through renderJobDescriptionMarkdown (render-markdown.tsx)
          rather than a raw `whitespace-pre-line` text dump. `stripHtml`
          (src/lib/jobs/extract-jd.ts) now converts ATS HTML into the small
          bold/bullet/paragraph markdown subset that renderer already knows
          how to render safely — same engine Farah's panel renders replies
          through, same guarantee that nothing here can construct an `<a>`,
          an `<img>`, or reach `dangerouslySetInnerHTML`, since the source is
          another company's job posting text, not this app's own copy.
          Dumping it as pre-formatted text showed the literal `**`/`-`
          characters instead of the bold sub-headers and tight bullet
          spacing they encode.
        */}
        <div data-testid="job-full-description">
          {renderJobDescriptionMarkdown(job.description)}
        </div>
      </div>

      {landingLinks.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-[13px]">
          <span className="font-semibold text-ink-soft">Explore more:</span>
          {landingLinks.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="inline-flex min-h-6 items-center text-rust underline underline-offset-2 hover:text-rust-hover"
            >
              {l.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
