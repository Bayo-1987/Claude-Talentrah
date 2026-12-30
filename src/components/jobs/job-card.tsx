import Link from "next/link";
import { BorderedCard, IconButton, Button, MatchTierBadge, buttonClasses } from "@/components/ui";
import { getCompanyInitials } from "@/lib/jobs/company-initials";
import { postingAgeLine } from "@/lib/jobs/freshness";
import { formatSalary } from "@/lib/jobs/format-salary";
import { stripMarkdownToPlainText } from "@/lib/jobs/extract-jd";
import { FarahJobMenu } from "@/components/jobs/farah-job-menu";
import { MatchBreakdown } from "@/components/jobs/match-breakdown";
import { ShareJobButton } from "@/components/jobs/share-job-button";
import { ReportJobMenu } from "@/components/jobs/report-job-menu";
import { MarkAppliedButton } from "@/components/jobs/mark-applied-button";
import { PromotedClickTracker } from "@/components/jobs/promoted-click-tracker";
import type { MatchExplanation } from "@/lib/matching/score";
import { toggleSaveAction, applyInAppAction, markAppliedExternallyAction } from "@/lib/applications/actions";
import type { CountryState } from "@/lib/jobs/country-events";
import type { Tables } from "@/lib/supabase/types";
import { isLinkOutPosting, provenanceLabel } from "@/lib/jobs/link-out";
import { normaliseApplyEmail } from "@/lib/jobs/apply-email";
import { postingApplyEmail, postingApplyLinkHost } from "@/lib/jobs/posting-apply-email";
import { ApplyByEmailLink, CARD_PRIMARY_LINK_CLASS } from "@/components/jobs/apply-by-email";
import { ApplyOnCompanySite } from "@/components/jobs/apply-on-company-site";
import { ClosingNotice } from "@/components/jobs/closing-notice";
import { JOB_CARD_ACTIONS_CLASS } from "@/lib/jobs/action-row-classes";
import { effectiveStatus } from "@/lib/jobs/posting-open";
import { acceptsApplications, jobPostingStatusMessage } from "@/lib/jobs/posting-status-message";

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

/**
 * "Zaria Digital · Remote · Remote · Entry" — confirmed live. `job.location`
 * and `WORK_TYPE_LABEL[job.work_type]` collide whenever a posting's location
 * field is itself the literal string "Remote", which schema-org/ATS sources
 * write as a real location value, not an edge case. Case-insensitive and not
 * scoped to the word "Remote" specifically: any two identical strings in the
 * meta line collapse to one, keeping the first occurrence's casing.
 */
export function dedupeMetaParts(parts: (string | null)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(part);
  }
  return result;
}

export interface JobCardProps {
  // Omit, not the full row: the feed query that supplies this (jobs/page.tsx)
  // fetches `description` pre-truncated via the generated `description_preview`
  // column (migration 0086) and never selects the raw preview column itself —
  // this component never reads it either, so the narrower type costs nothing
  // and matches what the query actually returns.
  // closed_at (0102) is also never selected by the feed query — it filters
  // to status = 'open', where closed_at is always null anyway.
  job: Omit<Tables<"job_postings">, "apply_link" | "apply_link_kind" | "apply_link_host" | "apply_email" | "description_preview" | "search_vector" | "closing_date_source" | "closed_at" | "unlisted_at" | "superseded_by" | "superseded_at" | "score_inputs_changed_at" | "banner_path" | "admin_review_decision" | "admin_review_note" | "admin_review_requested_at" | "admin_reviewed_at" | "admin_reviewed_by" | "claimed_by_organization_id" | "claimed_at" | "llm_enrichment_attempted_at" | "import_key" | "employer_closed_at"> & {
    /** 0274. Optional: a path that does not select the column (the promoted strip's RPC rows) leaves it undefined, which is treated as no address. */
    apply_email?: string | null;
    /** 0277 (PR-E4). Kind and host of the employer's career-site link; never the address. Optional for the same reason as apply_email. */
    apply_link_kind?: string | null;
    apply_link_host?: string | null;
  };
  score: number;
  isSaved: boolean;
  applicationStage: Tables<"applications">["stage"] | null;
  /** Paid placement. Labelled on the card; never affects the score shown. */
  isSponsored?: boolean;
  /**
   * The campaign this card is promoted under, when `isSponsored`. Only used
   * to attribute a click event (0128) — never rendered. `null`/absent for a
   * non-sponsored card, in which case no click tracking is wired up at all.
   */
  campaignId?: string | null;
  /** Drives the menu's free Vet answers. Already computed for `score`. */
  explanation: MatchExplanation;
  /**
   * Absolute origin for share links, resolved once by the page.
   *
   * Per-card would mean one `headers()` read per card; the value is identical
   * for every card in a render.
   */
  origin: string;
  /**
   * People who have actually applied, for an INTERNAL posting.
   *
   * `null` means unknown, and 0 means nobody — they are different facts and
   * the card says so differently. Unknown is the honest answer for an external
   * posting: it is advertised and applied to on someone else's site, so any
   * number we have is the fraction who happened to route through us, and a
   * confidently wrong count is worse than an absent one.
   */
  applicantCount?: number | null;
  /** Stage 12 apply-rate instrumentation — see src/lib/jobs/country-events.ts. */
  countryState: CountryState;
  /**
   * Whether the signed-in viewer has a base resume at all.
   *
   * `performInAppApply` (applications/actions.ts) accepts `resume_id: null`
   * by design — a query error there is fatal, a genuinely missing resume is
   * "legitimate", because the RECRUITER-facing answer still needs to be
   * correct in that case. What was missing was upstream of it: nothing
   * stopped the click from happening in the first place, so a resume-less
   * signed-in user could submit an application with nothing for the
   * recruiter to read. This gates that click, the same way `!user` already
   * gates it on the detail page for a signed-out visitor.
   */
  hasBaseResume: boolean;
}

export function JobCard({
  job,
  score,
  isSaved,
  applicationStage,
  isSponsored = false,
  campaignId = null,
  explanation,
  origin,
  applicantCount = null,
  countryState,
  hasBaseResume,
}: JobCardProps) {
  const metaParts = dedupeMetaParts([
    job.company_name,
    job.location,
    job.work_type ? WORK_TYPE_LABEL[job.work_type] : null,
    job.seniority ? SENIORITY_LABEL[job.seniority] : null,
  ]);

  // Apply mode and provenance are different questions: an imported posting is applied for on the employer's own site (link-out) but is not "sourced externally" (src/lib/jobs/link-out.ts).
  const isExternal = isLinkOutPosting(job);
  // The address a link-out posting can be applied to by email, or null (none stored, or not one plain address). `apply_email` is absent on rows from a path that does not select it (the promoted strip), which reads as null.
  const applyEmail = isExternal ? normaliseApplyEmail(job.apply_email) : null;
  // An employer's own posting that takes applications by email (PR-E2b): its own branch below, ahead of the link-out one; no in-app Apply.
  const internalApplyEmail = isExternal ? null : postingApplyEmail(job);
  // PR-E4: an employer's own posting that sends applications to their career site. Kind and host only; the control goes to /jobs/{id}/go.
  const internalApplyLink = isExternal ? null : postingApplyLinkHost(job);
  const provenance = provenanceLabel(job);
  // Own line, same call as the detail page (jobs/[id]/page.tsx) and the same
  // reason: the one fact on the card most worth scanning for shouldn't be
  // buried mid-string in the middot-joined company/location/seniority line.
  const salary = formatSalary(job);
  const alreadyApplied =
    applicationStage === "applied" ||
    applicationStage === "interviewing" ||
    applicationStage === "offer" ||
    applicationStage === "hired";

  // CLOSED-JOB-APPLY: the feed asks for open postings, but a posting can close between its reads (Saved tab), or pass its closing date before the sweep closes it. Such a card offers no way to apply
  // and no new save.
  const canApply = acceptsApplications(job);

  const card = (
    <BorderedCard data-testid="job-card" className="flex flex-col gap-3.5 p-5">
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center bg-ink font-display text-[15px] font-bold text-paper">
          {getCompanyInitials(job.company_name)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            {/*
              WRAPS, and the title carries `min-w-0`, because on a phone the
              title and the score do not fit on one line.

              A flex item defaults to `min-width: auto` and refuses to shrink
              below its own min-content width; the badge beside it is
              `flex-shrink-0`. So at 360px the two together pushed the PAGE to
              388px wide — a horizontal scrollbar on every phone.

              It surfaced when match scores first reached three digits: the
              badge reads "100% · Excellent" rather than "72% · Good", and
              those were the characters that stopped fitting. The overflow was
              latent well before that — a long enough title would have done it
              — so this is not a fix about one extra digit.

              Wrapping rather than only shrinking, because shrinking alone
              squeezed "Senior Content Designer" into three lines and broke
              the "sourced externally" pill across two. Dropping the score to
              its own line keeps the title readable and the pill intact.
              Nothing changes above the width where both fit: on desktop the
              row still reads title-left, score-right.
            */}
            <h3 className="min-w-0 text-[17px]">
              {/*
                Only the title text is the link, not the whole heading — the
                badges beside it describe the posting, they are not part of its
                name, and swallowing them into the anchor would put "sourced
                externally" inside the link text every screen reader announces.
              */}
              <Link
                href={`/jobs/${job.id}`}
                // No job page is fetched before a click, on any list (isJobPagePath).
                prefetch={false}
                data-ad-click={isSponsored ? "true" : undefined}
                className="inline-flex min-h-6 items-center text-ink no-underline hover:text-rust hover:underline"
              >
                {job.title}
              </Link>
              {provenance && (
                <span className="ml-2 border border-line px-2 py-0.5 font-display text-[10.5px] font-bold italic text-ink-soft">
                  {provenance}
                </span>
              )}
              {/*
                Solid --ink, like the company badge, and for the same reason:
                the three match tiers own green/rust/amber, and a fourth
                coloured pill here would read as a fourth tier. It is also
                visually unlike the italic serif "sourced externally", because
                the two say different things — one is where the job came from,
                the other is that someone paid for its position.

                The word is "Sponsored" and stays "Sponsored" everywhere.
              */}
              {isSponsored && (
                <span className="ml-2 bg-ink px-2 py-0.5 align-[0.15em] font-body text-[10px] font-bold tracking-[0.14em] text-paper uppercase">
                  Sponsored
                </span>
              )}
            </h3>
            <MatchTierBadge score={score} explanation={explanation} className="flex-shrink-0" />
          </div>
          <div className="mt-0.5 text-[13px] text-ink-soft">{metaParts.join(" · ")}</div>
          {salary && <div className="mt-1 text-[13.5px] font-semibold text-ink">{salary}</div>}
        </div>
      </div>

      {/*
        Stage 8, display-only step (see match-breakdown.tsx's own header for
        why this needs no scoring change): the single "99% · Excellent"
        eyebrow above doesn't say WHY it landed there. This does, from data
        the score already computed.
      */}
      <MatchBreakdown explanation={explanation} />

      <p data-testid="job-card-description" className="line-clamp-3 text-[14px] leading-relaxed text-ink-soft">
        {/*
          Stripped before slicing, not after: `stripHtml` (#262) can leave
          `**bold**`/`- bullet` markdown syntax in this column now, and
          truncating raw markdown risks cutting a `**` pair in half — a
          stray asterisk at the clamp boundary. This card excerpt never
          renders markdown (see render-markdown.tsx's own job for that,
          used only on the detail page), so the syntax needs to be gone,
          not rendered.
        */}
        {stripMarkdownToPlainText(job.description).slice(0, 280)}
      </p>

      {/*
        Below 760px the footer stacks: the age line on its own line, the action row under it across the card's whole content width. Side by side, the age line took a share of a
        narrow card and centred itself on the wrapped controls, which then packed into what was left (P3). The Farah launcher stands bottom LEFT, so the row below
        needs no reserve: its controls end at the card's right edge (JOB_CARD_ACTIONS_CLASS) and it keeps data-farah-avoid so the launcher spec still sweeps it. From 760px up this is the
        same single line as before.
      */}
      <div className="flex items-center justify-between border-t border-line pt-3.5 max-[760px]:flex-col max-[760px]:items-stretch max-[760px]:justify-start max-[760px]:gap-2.5">
        <div className="flex flex-col gap-[3px]">
          {/*
            One line, not two: e2e/feed-chrome.spec.ts pins every card's age
            and applicant-count facts to the SAME "Posted … ago · …" string
            (checked before Stage 5a existed), so postingAgeLine's own
            "· re-verified M" clause (external only, src/lib/jobs/freshness.ts)
            joins the applicant clause on this one span rather than splitting
            into a second line. Internal cards never get "re-verified" from
            postingAgeLine, so their line reads exactly as it did before:
            "Posted N days ago · N applicants".
          */}
          <span className="text-[12.5px] text-ink-soft">
            {/*
              A KNOWN count is shown at zero too. "0 applicants" is a real and
              useful thing for a seeker to know — an untouched posting is a
              better bet than a crowded one.

              An UNKNOWN count is not mentioned at all (send-498). This used to
              print "Applicant count unavailable" on every external card and on
              any card whose lookup failed: a line about something the reader
              cannot act on. It was kept so a missing line would not be
              ambiguous with zero, but zero is printed, so a card that says
              nothing about applicants is simply a card with no count to give.
            */}
            {applicantCount === null
              ? postingAgeLine(job)
              : `${postingAgeLine(job)} · ${applicantCount} ${applicantCount === 1 ? "applicant" : "applicants"}`}
          </span>
          <ClosingNotice job={job} />
          {!canApply && <span className="text-[12.5px] font-semibold text-amber">{jobPostingStatusMessage(effectiveStatus(job))}</span>}
        </div>
        {/*
          WRAPS, because at phone widths it did not fit and nothing gave.
          This row is 350px of Save / Share / Ask Farah / Report / Apply, and
          it sat in a `justify-between` footer as a non-shrinking block: the
          document measured 456px wide against a 390px viewport, and against
          360 and 412 too — the same 456 every time, because the row's width is
          intrinsic and does not respond to the screen at all.

          `flex-wrap` is what lets it respond. A wrapping flex container's
          min-content width is its widest CHILD rather than the sum of them, so
          the row can shrink and spill onto another line instead of pushing the
          page sideways. `justify-end` keeps the buttons against the right edge
          once they wrap, where they were before.

          ONLY BELOW 760, and that boundary was measured rather than assumed.
          Wrapping unconditionally also changed widths that were never broken:
          the row went from 81px to 124px tall at 768 and 61px to 90px at 1024,
          because `flex-wrap` lets a flex item shrink past its max-content
          width and `justify-between` then does exactly that. 1280 was
          identical either way. So the wrap is gated to the same 760px the
          shell uses, and 768 and up render as they did before.

          The card is roomier below 760 than just above it, which is not
          intuitive: the Farah panel stacks there, so the content column is
          711px at 759 and 400px at 760. The overflow this fixes is at 360-412,
          where the column is 312-364 and the row's 350px does not fit.
        */}
        <div
          data-testid="job-card-actions"
          data-farah-avoid="true"
          className={JOB_CARD_ACTIONS_CLASS}
        >
          {(canApply || isSaved) && (
            <form action={toggleSaveAction.bind(null, job.id)}>
              {/*
                A real toggle (send-498): aria-pressed carries the state, and the label still names what pressing it does,
                the same pairing password-field.tsx uses. IconButton draws a pressed button differently (border, fill,
                icon colour), so the saved state is not only a filled glyph.
              */}
              <IconButton aria-label={isSaved ? "Unsave" : "Save"} aria-pressed={isSaved} type="submit">
                <svg width="16" height="16" viewBox="0 0 20 20" fill={isSaved ? "currentColor" : "none"}>
                  <path
                    d="M10 16.5 C6 13.5 2.5 10.8 2.5 7.3 A3.8 3.8 0 0 1 10 5.3 A3.8 3.8 0 0 1 17.5 7.3 C17.5 10.8 14 13.5 10 16.5Z"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                </svg>
              </IconButton>
            </form>
          )}
          <ShareJobButton
            jobId={job.id}
            jobTitle={job.title}
            companyName={job.company_name}
            origin={origin}
          />
          {/*
            Report sits before Ask Farah, and as an icon rather than a word:
            it is the least-used action on the card, and putting it beside
            Apply — or spelling it out mid-row between Save and Share — would
            give a takedown request more weight than applying.

            Grouping it with the other two circular buttons is also what keeps
            the row honest about hierarchy: glyphs are the quiet actions, text
            is the loud one, and Apply is the only text button left.
          */}
          <ReportJobMenu jobId={job.id} jobTitle={job.title} />
          <FarahJobMenu jobId={job.id} jobTitle={job.title} companyName={job.company_name} />

          {alreadyApplied ? (
            <span className="inline-flex min-h-10 items-center px-4 text-[13.5px] font-semibold text-green">
              Applied
            </span>
          ) : !canApply ? null : isExternal ? (
            <>
              <form action={markAppliedExternallyAction.bind(null, job.id, countryState)}>
                <MarkAppliedButton />
              </form>
              {job.external_url && (
                <a
                  href={job.external_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-ad-click={isSponsored ? "true" : undefined}
                  className="inline-flex min-h-10 items-center justify-center border-none bg-ink px-[18px] py-[10px] font-body text-[13.5px] font-semibold text-paper no-underline transition-colors hover:bg-rust"
                >
                  Apply on company site
                </a>
              )}
              {applyEmail && (
                <ApplyByEmailLink address={applyEmail} title={job.title} variant="card" secondary={!!job.external_url} sponsored={isSponsored} />
              )}
              {/* No company link and no usable address: a lone "Mark as applied" would give the seeker no way to apply. The job page has the full posting. Not an ad click. */}
              {!job.external_url && !applyEmail && (
                <Link href={`/jobs/${job.id}`} prefetch={false} className={CARD_PRIMARY_LINK_CLASS}>
                  See how to apply
                </Link>
              )}
            </>
          ) : internalApplyEmail ? (
            <>
              <form action={markAppliedExternallyAction.bind(null, job.id, countryState)}>
                <MarkAppliedButton />
              </form>
              <ApplyByEmailLink address={internalApplyEmail} title={job.title} variant="card" sponsored={isSponsored} />
            </>
          ) : internalApplyLink ? (
            <>
              <form action={markAppliedExternallyAction.bind(null, job.id, countryState)}>
                <MarkAppliedButton />
              </form>
              <ApplyOnCompanySite jobId={job.id} host={internalApplyLink} variant="card" sponsored={isSponsored} />
            </>
          ) : !hasBaseResume ? (
            /*
             * A signed-in seeker with no base resume at all could still
             * click Apply — `performInAppApply` treats a missing resume as
             * "legitimate" and inserts `resume_id: null`, which is correct
             * for the RECRUITER-facing case, but nothing here stopped the
             * click from happening in the first place. Confirmed live in
             * production, not hypothetical: one real internal application
             * exists with `resume_id IS NULL`, from a user who deliberately
             * skipped resume upload at onboarding.
             *
             * `/resume-builder`, NOT `/onboarding` — `/onboarding` redirects
             * away immediately for anyone with `onboarding_skipped_at` set
             * (see that page's own comment), which is exactly the user this
             * gate exists for: it would silently bounce them straight back
             * here with still no resume, the identical dead-end shape
             * `first-base-resume-panel.tsx` already had to fix once.
             * `/resume-builder` mounts its upload panel unconditionally,
             * regardless of skip status.
             */
            <Link
              href="/resume-builder"
              className={buttonClasses("primary", "sm", "no-underline")}
            >
              Add a resume to apply
            </Link>
          ) : (
            <form action={applyInAppAction.bind(null, job.id, countryState)}>
              {/*
                send-327 scope note: this card's one-click apply is the same
                button for a job that has screening questions or an assessment:
                the form is on the job DETAIL page (jobs/[id]/page.tsx,
                ScreeningGateApply), and the server sends this click there
                when the job has required items (application-form.ts). Checking
                per-card here would mean either an N+1 query across the whole
                feed or widening the feed's own job-loading query, and the
                feed's value is fast scanning, not filling in a form inline
                — a deliberate v1 scope line, not an oversight. A candidate
                who wants to answer screening questions clicks through to the
                detail page, which already shows the full JD.

                Deliberately NOT `data-ad-click` here, unlike the title link
                and the external "Apply on company site" anchor above. Both
                of those are plain navigations the delegated click tracker is
                the ONLY way to observe. This button is a form submit —
                `applyInAppAction` itself already records the click (and, on
                success, the apply) server-side, unconditionally, the moment
                it runs. Marking this too would only add a redundant client
                beacon for the same event `record_ad_event`'s own per-minute
                dedup would collapse back to one row anyway — harmless, but
                pointless.
              */}
              <Button size="sm" type="submit">
                Apply
              </Button>
            </form>
          )}
        </div>
      </div>
    </BorderedCard>
  );

  // Only a sponsored card with a real campaign to attribute to gets wrapped —
  // zero extra client JS for the overwhelming majority of cards. See
  // promoted-click-tracker.tsx's own header for what it actually listens for.
  return isSponsored && campaignId ? (
    <PromotedClickTracker campaignId={campaignId} jobPostingId={job.id}>
      {card}
    </PromotedClickTracker>
  ) : (
    card
  );
}
