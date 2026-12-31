"use server";

import { takesApplicationsByEmail, takesApplicationsOffPlatform } from "@/lib/jobs/posting-apply-email";
import { FORM_INCOMPLETE_ERROR_CODE, FORM_REQUIRED_MESSAGE, hasApplied, hasRequiredItems, readApplicationForm } from "@/lib/applications/application-form";
import { acceptsApplications } from "@/lib/jobs/posting-status-message";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { InsufficientCreditsError, grantCredits, spendCredits } from "@/lib/credits/spend";
import { CREDIT_COSTS } from "@/lib/credits/costs";
import { logCreditGateEvent } from "@/lib/credits/gate-events";
import { checkPassCoverage, DAILY_CAP_MESSAGE } from "@/lib/passes/entitlement";
import { hasUneditedExampleContent } from "@/lib/resume-builder/example-guard";
import type { StructuredResume } from "@/lib/resume/types";
import {
  AUTO_APPLY_DAILY_SUBMIT_CAP,
  AUTO_APPLY_FREE_PER_WEEK,
  AUTO_APPLY_MIN_SCORE,
} from "./config";
import { scanAndQueue } from "./queue";
import { UserFacingSubmitError } from "./user-facing-error";
import { loadJobSnapshot } from "@/lib/applications/job-snapshot";
import { captureEvent } from "@/lib/analytics/posthog";

export type AutoApplyResult =
  | { ok: true; outcome: "submitted" | "handed_off" | "dismissed"; externalUrl?: string | null }
  | { ok: false; error: string };

/** What an action tells the person when a database call fails: what failed and what to do. The database's own text goes to the server log with the action name and the user id, never to the person. */
const TRY_AGAIN = "Please try again, or contact support if it keeps happening.";

async function requireUserId(): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  return user.id;
}

/**
 * Toggle Auto-Apply on or off.
 *
 * The only Auto-Apply value a user is allowed to write, and the only one that
 * goes through their own client — so the RLS policy is what authorises it,
 * exactly as the employer surface does with organisations. `enabled_at` is a
 * server observation and is not in the column grant (0033), so it is stamped
 * with the service role.
 */
export async function setAutoApplyEnabledAction(enabled: boolean): Promise<AutoApplyResult> {
  const userId = await requireUserId();
  const admin = createServiceRoleClient();

  const { error } = await admin.from("auto_apply_settings").upsert(
    {
      user_id: userId,
      enabled,
      enabled_at: enabled ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) {
    console.error(`[setAutoApplyEnabledAction] settings update failed for user ${userId}:`, error.message);
    return { ok: false, error: `Couldn't update Auto-Apply. ${TRY_AGAIN}` };
  }

  // Both directions are a real signal, not just noise when turned on.
  captureEvent(userId, "auto_apply_toggled", { enabled });

  // Turning it on should produce something to review immediately, otherwise the
  // feature looks broken until the next feed load.
  if (enabled) {
    try {
      await scanAndQueue(userId);
    } catch (err) {
      // A failed scan is not a failed toggle — the next feed load retries.
      // Logged rather than discarded: retrying forever is indistinguishable
      // from working, so a scan that fails every time leaves the user with an
      // Auto-Apply that is on and permanently empty and leaves us with no
      // record that it ever ran.
      console.error("[auto-apply] scan after enabling failed:", err);
    }
  }

  revalidatePath("/jobs");
  revalidatePath("/auto-apply");
  return { ok: true, outcome: enabled ? "submitted" : "dismissed" };
}

/**
 * Confirm a queued match — the only path that creates an application the user
 * did not click "Apply" on.
 *
 * Every gate lives in `auto_apply_claim_submission` (0034), which runs the
 * threshold re-check, the cap and the affordability check inside a single
 * per-user lock. Nothing here re-decides any of that; this function's job is to
 * carry out what the claim authorised, and to release the claim if it can't.
 */
export async function confirmAutoApplyAction(queueId: string): Promise<AutoApplyResult> {
  const userId = await requireUserId();
  const admin = createServiceRoleClient();

  // PR-E2b: a queue row can predate the employer's switch to email (only an application blocks the switch, a queued match does not). Re-read the job here, before anything is claimed or charged.
  const { data: queued, error: queuedError } = await admin
    .from("auto_apply_queue")
    .select("job_posting_id, job_postings(apply_email, apply_link_kind, status, expires_at)")
    .eq("id", queueId)
    .eq("user_id", userId)
    .maybeSingle();
  // Fail closed: a read that failed is not "no address". The database's own text goes to the log with the ids; the person gets the same line a failed claim gets.
  if (queuedError) {
    console.error(`[confirmAutoApplyAction] could not read the job for user ${userId}, queue ${queueId}:`, queuedError.message);
    return { ok: false, error: "Couldn't confirm. Please try again." };
  }
  // EXPIRED-AT-READ: a job past its closing date is refused before the claim, so nothing is charged. A check in front of the claim, not the gate: the claim's own SQL reads `status` alone until its migration.
  if (queued?.job_postings && !acceptsApplications(queued.job_postings)) {
    return { ok: false, error: explain("job_closed") };
  }
  if (takesApplicationsOffPlatform(queued?.job_postings)) {
    return {
      ok: false,
      error: takesApplicationsByEmail(queued?.job_postings)
        ? "This job now takes applications by email, so it can't be confirmed here."
        : "This job now takes applications on the company's own site, so it can't be confirmed here.",
    };
  }

  // An employer's job with required items is applied for on its page, where they are answered. Refused before the claim, so nothing is charged and the row stays queued.
  if (queued?.job_posting_id) {
    const [form, applied] = await Promise.all([
      readApplicationForm(admin, queued.job_posting_id),
      admin.from("applications").select("stage, applied_at").eq("user_id", userId).eq("job_posting_id", queued.job_posting_id).maybeSingle(),
    ]);
    if (!form || applied.error) return { ok: false, error: "Couldn't confirm. Please try again." };
    if (form.inApp && hasRequiredItems(form) && !hasApplied(applied.data)) return { ok: false, error: FORM_REQUIRED_MESSAGE };
  }

  /*
   * Checked in TS, before the locked claim — not the money-critical part of
   * this gate (that stays entirely inside 0034/0088's lock, see that
   * migration's own header for why bolting pass-coverage on around the RPC
   * would be wrong there), just the boolean the lock needs to know. The
   * fair-use cap (src/lib/passes/entitlement.ts) rides along on the same
   * check, so a pass holder hammering Auto-Apply confirmations is bounded
   * by the same 30/day ceiling every other pass-covered action is —
   * independent of, and on top of, Auto-Apply's own unchanged 5/day
   * submission cap.
   */
  const coverage = await checkPassCoverage(userId);

  const { data: verdicts, error: claimError } = await admin.rpc("auto_apply_claim_submission", {
    p_user_id: userId,
    p_queue_id: queueId,
    p_min_score: AUTO_APPLY_MIN_SCORE,
    p_daily_cap: AUTO_APPLY_DAILY_SUBMIT_CAP,
    p_free_per_week: AUTO_APPLY_FREE_PER_WEEK,
    p_credit_cost: CREDIT_COSTS.autoApplySubmission,
    p_has_active_pass: coverage.covered,
  });
  if (claimError) {
    // The database's own wording stays in the server log with the ids; the person gets a plain sentence.
    console.error(`[confirmAutoApplyAction] claim failed for user ${userId}, queue ${queueId}:`, claimError.message);
    return { ok: false, error: "Couldn't confirm. Please try again." };
  }

  const verdict = verdicts?.[0];
  if (!verdict) return { ok: false, error: "Couldn't confirm: no response from the queue." };

  if (!verdict.ok) {
    return {
      ok: false,
      error:
        verdict.reason === "insufficient_credits" && !coverage.covered && coverage.reason === "daily_cap_reached"
          ? DAILY_CAP_MESSAGE
          : explain(verdict.reason),
    };
  }

  // Auto-Apply had no funnel visibility at all before this — every other
  // pass-covered action logs a gate event, and this is the one place that
  // actually learns "covered by pass" only after the locked RPC decided it,
  // rather than before like the other five.
  if (verdict.pass_covered) {
    const { data: coveredProfile } = await admin
      .from("profiles")
      .select("credits_balance")
      .eq("id", userId)
      .single();
    await logCreditGateEvent({
      userId,
      reason: "auto_apply_run",
      creditsRequired: 0,
      creditsAvailable: coveredProfile?.credits_balance ?? 0,
      outcome: "covered_by_pass",
      relatedEntityId: queueId,
    });
  }

  // ---- External: hand off, never submit. -------------------------------
  // Talentrah has no ATS integration; confirming an external match records the
  // hand-off and returns the source URL for the user to finish themselves. It
  // deliberately does NOT create an "applied" row — claiming they applied when
  // they have only been handed a link would be a lie in their own tracker.
  if (verdict.reason === "handed_off") {
    const { data: job } = await admin
      .from("job_postings")
      .select("external_url")
      .eq("id", verdict.job_posting_id!)
      .maybeSingle();

    // Snapshotted at creation, same as every other applications write
    // (src/lib/applications/job-snapshot.ts) — this upsert was the one
    // Stage 5a's own sweep missed (it only patched toggleSaveAction,
    // applyInAppAction and markAppliedExternallyAction), which left every
    // Auto-Apply row without the fallback Stage 5b's SET NULL FK now depends
    // on. See migration 0102's header for the backfill this gap forced.
    await admin.from("applications").upsert(
      {
        user_id: userId,
        job_posting_id: verdict.job_posting_id!,
        stage: "saved",
        source: "auto_apply",
        manual_job_snapshot: await loadJobSnapshot(admin, verdict.job_posting_id!),
      },
      { onConflict: "user_id,job_posting_id" },
    );

    revalidatePath("/auto-apply");
    revalidatePath("/tracker");
    return { ok: true, outcome: "handed_off", externalUrl: job?.external_url ?? null };
  }

  // ---- Internal: a real submission on the user's behalf. ----------------
  // Set only once a real charge has been taken, so the catch below gives back exactly what was spent and nothing when the spend itself failed or nothing was charged.
  let chargeTaken = false;
  try {
    if (verdict.charge > 0) {
      await spendCredits(userId, verdict.charge, "auto_apply_run", queueId);
      chargeTaken = true;
    }

    const { data: baseResume } = await admin
      .from("resumes")
      .select("id, structured_content")
      .eq("user_id", userId)
      .eq("is_base", true)
      .maybeSingle();

    /*
     * Stage 3.1's export guard, applied here too: a resume Auto-Apply is
     * about to submit on the user's behalf must not still be carrying
     * unedited "Start from an example" placeholder content — see
     * example-guard.ts. Nothing in this codebase can put example content
     * into the base resume today (createResumeAction never sets is_base,
     * and the only path that does — upsertBaseResume — is upload/parse
     * only), so this is future-proofing rather than a reachable bug fix
     * right now; it costs one pure-function check and closes the door before
     * any "use this as my base resume" feature could ever open it.
     *
     * A thrown error, not an early return: this needs to land in the SAME
     * catch block below that releases the auto_apply_queue claim, same as
     * every other failure in this section (a real submission that never
     * happened must not silently consume the allowance).
     */
    if (
      baseResume?.structured_content &&
      hasUneditedExampleContent(baseResume.structured_content as unknown as StructuredResume)
    ) {
      throw new UserFacingSubmitError(
        "your resume still has unedited example content — update it in the Resume Builder first",
      );
    }

    // Same fallback as the handed_off branch above — see that comment.
    const snapshot = await loadJobSnapshot(admin, verdict.job_posting_id!);

    const { data: application, error: appError } = await admin
      .from("applications")
      .upsert(
        {
          user_id: userId,
          job_posting_id: verdict.job_posting_id!,
          resume_id: baseResume?.id ?? null,
          stage: "applied",
          source: "auto_apply",
          applied_at: new Date().toISOString(),
          manual_job_snapshot: snapshot,
        },
        { onConflict: "user_id,job_posting_id" },
      )
      .select("id")
      .single();
    // The job gained a required item after the check above: the claim is released below, as for any submission that did not happen.
    if (appError?.code === FORM_INCOMPLETE_ERROR_CODE) throw new UserFacingSubmitError(FORM_REQUIRED_MESSAGE);
    if (appError) throw new Error(appError.message);

    await admin
      .from("auto_apply_queue")
      .update({ application_id: application!.id })
      .eq("id", queueId);
  } catch (err) {
    // Release the claim so the allowance isn't silently consumed by a
    // submission that never happened. The claim being reversible is why 0034
    // can safely mark the row before this runs.
    await admin
      .from("auto_apply_queue")
      .update({ status: "pending", decided_at: null, credits_spent: 0 })
      .eq("id", queueId);

    // The spend above has no idempotency key and wrote its ledger row, so a submission that fails after it must give the charge back, or a retry would charge again. Same reason as the spend with a positive
    // delta, the way Farah's paid-hold refund works. A failed refund is logged and never changes what the person is told.
    if (chargeTaken) {
      try {
        await grantCredits(userId, verdict.charge, "auto_apply_run", queueId);
      } catch (refundErr) {
        console.error(
          `[confirmAutoApplyAction] REFUND FAILED for user ${userId}, queue ${queueId}, charge=${verdict.charge}: the credit taken for a submission that did not complete was not given back:`,
          refundErr instanceof Error ? refundErr.message : refundErr,
        );
      }
    }
    // Only errors written for the person reach them (matched by type, not by text: spendCredits' own "Couldn't spend credits: ..." messages carry ledger text). Anything else goes to the server log with the ids.
    if (err instanceof InsufficientCreditsError || err instanceof UserFacingSubmitError) {
      return { ok: false, error: `Couldn't submit: ${err.message}` };
    }
    if (err instanceof Error) {
      console.error(`[confirmAutoApplyAction] submit failed for user ${userId}, queue ${queueId}:`, err.message);
      return { ok: false, error: "Couldn't submit. Please try again." };
    }
    return { ok: false, error: "Couldn't submit." };
  }

  revalidatePath("/auto-apply");
  revalidatePath("/jobs");
  revalidatePath("/tracker");
  return { ok: true, outcome: "submitted" };
}

export async function dismissAutoApplyAction(queueId: string): Promise<AutoApplyResult> {
  const userId = await requireUserId();
  const admin = createServiceRoleClient();

  // Scoped to the session user AND to `pending`, so a dismiss cannot rewrite an
  // already-submitted entry's history in the log.
  const { error } = await admin
    .from("auto_apply_queue")
    .update({ status: "dismissed", decided_at: new Date().toISOString() })
    .eq("id", queueId)
    .eq("user_id", userId)
    .eq("status", "pending");
  if (error) {
    console.error(`[dismissAutoApplyAction] dismiss failed for user ${userId}, queue ${queueId}:`, error.message);
    return { ok: false, error: `Couldn't dismiss. ${TRY_AGAIN}` };
  }

  revalidatePath("/auto-apply");
  return { ok: true, outcome: "dismissed" };
}

function explain(reason: string): string {
  switch (reason) {
    case "not_found":
      return "That match is no longer in your queue.";
    case "already_decided":
      return "You've already decided on that one.";
    case "job_closed":
      return "That job has since closed, so it wasn't applied to.";
    case "below_threshold":
      return `That job no longer scores ${AUTO_APPLY_MIN_SCORE}+ against your resume, so Auto-Apply won't submit it.`;
    case "thin_match":
      return "This match doesn't have enough verified overlap to auto-apply yet.";
    case "daily_cap":
      return `You've hit the Auto-Apply limit of ${AUTO_APPLY_DAILY_SUBMIT_CAP} submissions a day. It resets as the oldest one passes 24 hours.`;
    case "insufficient_credits":
      return `You've used your ${AUTO_APPLY_FREE_PER_WEEK} free Auto-Applies this week, and there aren't enough credits for the next one (${CREDIT_COSTS.autoApplySubmission} credits).`;
    default:
      return "Couldn't confirm that one.";
  }
}
