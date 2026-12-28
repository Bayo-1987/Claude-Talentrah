import Link from "next/link";
import { getOptionalUser, requireUser } from "@/lib/auth/require-user";
import { createClient } from "@/lib/supabase/server";
import { EyebrowLabel } from "@/components/ui";
import { StageFilterBar } from "@/components/tracker/stage-filter-bar";
import { ManualEntryForm } from "@/components/tracker/manual-entry-form";
import { TrackerCard, type TrackerEntry } from "@/components/tracker/tracker-card";
import { HiredReferralBanner } from "@/components/tracker/hired-referral-banner";
import { Constants, type Enums } from "@/lib/supabase/types";
import { parseResumeSnapshot } from "@/lib/applications/resume-snapshot";
import { pageMetadata } from "@/lib/seo/site";
import { acceptsApplications } from "@/lib/jobs/posting-status-message";
import { loadBookedInterviewsFor } from "@/lib/interviews/read";
import { TrackerPublicLanding } from "@/components/tracker/public-landing";

/**
 * send-484 — /tracker used to redirect every signed-out visitor to /login (a 307 from proxy.ts, before
 * this page ran). It is now a real public landing page for them, so its metadata branches on auth state
 * exactly as /scholarships' does (send-480). `getOptionalUser()` is React `cache()`d, so this costs nothing
 * beyond the identical call the page below makes in the same request. A signed-in visitor keeps the plain
 * title this page always had — deep-equal-tested in tests/tracker/page-metadata.test.ts, because an added
 * description or canonical would be a change to the authenticated page's head.
 *
 * Takes no searchParams, deliberately: the canonical is the bare path, so /tracker?stage=offer&sort=oldest
 * (crawlable now) collapses into it.
 */
export async function generateMetadata() {
  const session = await getOptionalUser();
  if (session) return { title: "Job Tracker — Talentrah" };

  return pageMetadata({
    title: "Job Tracker: Every Application in One Place — Talentrah",
    description:
      "Follow each job from saved to hired: add jobs you found elsewhere, keep notes, and see when an employer opens your resume. Free with an account.",
    path: "/tracker",
  });
}

type SearchParams = Promise<{ stage?: string; sort?: string; justHired?: string }>;
type ApplicationStage = Enums<"application_stage">;

const VALID_STAGES: readonly string[] = Constants.public.Enums.application_stage;

export default async function TrackerPage({ searchParams }: { searchParams: SearchParams }) {
  /*
   * send-484 — signed-out branch, added ABOVE the existing signed-in body, which is otherwise untouched:
   * same requireUser(), same queries, same markup. A session with no profile row degrades to "signed out"
   * here (getOptionalUser's documented behaviour) rather than redirecting. Static copy, nothing to fetch,
   * so nothing here can fail.
   */
  if (!(await getOptionalUser())) return <TrackerPublicLanding />;

  const { user, profile } = await requireUser();
  const params = await searchParams;
  const stage = VALID_STAGES.includes(params.stage ?? "")
    ? (params.stage as ApplicationStage)
    : "all";
  const sort = params.sort === "oldest" ? "oldest" : "newest";

  const supabase = await createClient();

  const [{ data: rows }, { count: totalCount }] = await Promise.all([
    (() => {
      let query = supabase
        .from("applications")
        .select(
          // resume_snapshot / cover_letter_snapshot are the fallback for a
          // resume the user has since deleted (0094): the FK is nulled, so
          // without these the card would silently stop saying what was sent.
          "id, stage, applied_at, notes, updated_at, created_at, job_posting_id, manual_job_snapshot, resume_id, cover_letter_id, resume_snapshot, cover_letter_snapshot, job_postings(company_name, title, location, external_url, status, expires_at), application_stage_events(stage, changed_at)",
        )
        .eq("user_id", user.id);
      if (stage !== "all") query = query.eq("stage", stage);
      return query;
    })(),
    supabase
      .from("applications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id),
  ]);

  // The partial counterweight to 0125's implicit-consent decision (CLAUDE.md):
  // one RPC for every visible application id, not one per card. Only ids an
  // employer has actually opened come back at all (0126) — everything else
  // simply has no entry in the map, which is what makes "no key" the correct
  // absent-state check below rather than a placeholder value.
  const { data: viewStatusRows } = (rows ?? []).length
    ? await supabase.rpc("seeker_application_view_status", {
        p_application_ids: (rows ?? []).map((row) => row.id),
      })
    : { data: [] as { application_id: string; first_viewed_at: string }[] };
  const firstViewedAtByApplicationId = new Map(
    (viewStatusRows ?? []).map((r) => [r.application_id, r.first_viewed_at]),
  );

  // 0253: the "Interview scheduled, <date>" line comes from the booking, never from the stage (a candidate archiving a card cancels nothing). A failure here only means no line: the tracker itself never waits on it.
  const interviews = await loadBookedInterviewsFor(user.id, (rows ?? []).map((row) => row.id)).catch(() => new Map<string, { startsAt: string; offerId: string }>());

  const entries: TrackerEntry[] = (rows ?? []).map((row) => {
    const snapshot = row.manual_job_snapshot as {
      companyName: string;
      title: string;
      url?: string;
      location?: string;
    } | null;
    const job = row.job_postings;

    return {
      id: row.id,
      stage: row.stage,
      appliedAt: row.applied_at,
      notes: row.notes,
      updatedAt: row.updated_at,
      companyName: job?.company_name ?? snapshot?.companyName ?? "Unknown company",
      title: job?.title ?? snapshot?.title ?? "Untitled role",
      location: job?.location ?? snapshot?.location ?? null,
      // CLOSED-JOB-APPLY: no link to the employer's page once the posting is closed, removed or past its closing date. No joined row for a tracked posting means it is hidden from this
      // seeker (removed, among others), so the stored link is not offered either. A job the seeker typed in has no posting and keeps its link.
      url: row.job_posting_id && (!job || !acceptsApplications(job)) ? null : (job?.external_url ?? snapshot?.url ?? null),
      isManual: !row.job_posting_id,
      resumeId: row.resume_id,
      coverLetterId: row.cover_letter_id,
      /*
       * Only parsed when the live FK is gone. A snapshot is written at delete
       * time and never cleared, so a row could in principle hold both — the
       * live resume is the better answer whenever it still exists, since it is
       * the one the user can open and edit.
       */
      resumeSnapshotTitle: row.resume_id ? null : (parseResumeSnapshot(row.resume_snapshot)?.title ?? null),
      coverLetterSnapshotTitle: row.cover_letter_id
        ? null
        : (parseResumeSnapshot(row.cover_letter_snapshot)?.title ?? null),
      history: (row.application_stage_events ?? [])
        .map((h) => ({ stage: h.stage, changedAt: h.changed_at }))
        .sort((a, b) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime()),
      firstViewedAt: firstViewedAtByApplicationId.get(row.id) ?? null,
      interview: interviews.get(row.id) ?? null,
    };
  });

  entries.sort((a, b) => {
    const aTime = new Date(a.appliedAt ?? a.history[0]?.changedAt ?? 0).getTime();
    const bTime = new Date(b.appliedAt ?? b.history[0]?.changedAt ?? 0).getTime();
    return sort === "newest" ? bTime - aTime : aTime - bTime;
  });

  const justHiredEntry = params.justHired
    ? entries.find((e) => e.id === params.justHired && e.stage === "hired")
    : undefined;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <EyebrowLabel>Every job, one place</EyebrowLabel>
        <h1 className="mt-1.5 text-[26px]">Job Tracker</h1>
      </div>

      {justHiredEntry && (
        <HiredReferralBanner jobTitle={justHiredEntry.title} referralCode={profile.referral_code} />
      )}

      <ManualEntryForm />

      <StageFilterBar stage={stage} sort={sort} />

      {(totalCount ?? 0) === 0 ? (
        <p className="py-12 text-center text-[14.5px] text-ink-soft">
          Nothing tracked yet — save a job from{" "}
          <Link href="/jobs" className="underline hover:text-rust">
            the feed
          </Link>{" "}
          or add one you applied to elsewhere above.
        </p>
      ) : entries.length === 0 ? (
        <p className="py-12 text-center text-[14.5px] text-ink-soft">
          Nothing in this stage yet.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {entries.map((entry) => (
            <TrackerCard key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}
