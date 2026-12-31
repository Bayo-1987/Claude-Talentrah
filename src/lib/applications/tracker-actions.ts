"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sendHiredMomentEmail } from "@/lib/notifications/hired-moment/send";
import type { Enums } from "@/lib/supabase/types";
import { isTrackerStage } from "@/lib/tracker/stages";
import { submittedValues } from "@/lib/forms/keep-input";
import type { TrackerActionState } from "./tracker-state";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  answersCover,
  APPLIED_STAGES,
  CLOSED_UNANSWERED_MESSAGE,
  FORM_INCOMPLETE_ERROR_CODE,
  FORM_REQUIRED_MESSAGE,
  hasRequiredItems,
  readApplicationForm,
  readStoredForm,
  responseCovers,
} from "./application-form";

const CHECK_FAILED = "Couldn't check this job. Please try again.";

function couldNotCheck(applicationId: string, detail: string): TrackerActionState {
  console.error(`[tracker] could not check the job before a stage change (application ${applicationId}): ${detail}`);
  return { status: "error", message: CHECK_FAILED };
}

async function getAuthedUserId() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  return { supabase, userId: user.id };
}

/** A job applied to outside Talentrah — no job_postings row, just enough to render a card. */
export async function addManualEntryAction(_prev: TrackerActionState, formData: FormData): Promise<TrackerActionState> {
  const { supabase, userId } = await getAuthedUserId();

  const companyName = String(formData.get("companyName") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const url = String(formData.get("url") ?? "").trim();
  const location = String(formData.get("location") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();
  const typed = submittedValues(formData, ["companyName", "title", "url", "location", "notes", "stage"]);

  /*
   * The stage is checked, not cast. This used to be `String(...) as Enums<"application_stage">`, so any posted value
   * went straight into the INSERT. A Server Action is a public POST endpoint; the form's <select> only offers valid
   * options, which constrains nobody who builds the request by hand. An absent field is the form's own default.
   */
  const rawStage = formData.get("stage");
  const stage = rawStage === null ? "saved" : rawStage;

  if (!companyName || !title) {
    return { status: "error", message: "Company and title are required.", values: typed };
  }
  if (!isTrackerStage(stage)) {
    return { status: "error", message: "Pick a valid stage.", values: typed };
  }

  /*
   * Not sent for a manually added Hired entry: the hired-moment email and the referral banner belong to MOVING an
   * application to Hired (updateStageAction), not to recording a job the person already got. Hired stays terminal
   * afterwards (0037, which fires on UPDATE only).
   */
  const { error } = await supabase.from("applications").insert({
    user_id: userId,
    job_posting_id: null,
    manual_job_snapshot: {
      companyName,
      title,
      url: url || undefined,
      location: location || undefined,
    },
    stage,
    source: "manual",
    notes: notes || null,
    applied_at: stage === "saved" ? null : new Date().toISOString(),
  });

  /*
   * The insert's result is read. It used to be dropped, so a row the database refused looked exactly like one that
   * landed: the page revalidated, the form closed, and nothing appeared.
   */
  if (error) {
    console.error(`[tracker] add manual entry failed (user ${userId}): ${error.message}`);
    return { status: "error", message: "Could not add that job. Nothing was saved; please try again.", values: typed };
  }

  revalidatePath("/tracker");
  return { status: "success", message: "Added to your tracker." };
}

/**
 * Changing to "hired" is a deliberate, distinct action (build-prompt §2.5,
 * M7 spec §3) — the confirmation happens client-side (StageSelect) before
 * this ever gets called; this action just needs applied_at backfilled if a
 * manual entry skips straight from "saved" to a later stage without ever
 * going through "applied".
 */
export async function updateStageAction(applicationId: string, _prev: TrackerActionState, formData: FormData): Promise<TrackerActionState> {
  const { supabase, userId } = await getAuthedUserId();
  const stage = String(formData.get("stage") ?? "") as Enums<"application_stage">;
  const expectedStage = String(formData.get("expectedStage") ?? "");

  const { data: existing, error: existingError } = await supabase
    .from("applications")
    .select("applied_at, stage, job_posting_id")
    .eq("id", applicationId)
    .eq("user_id", userId)
    .single();

  /*
   * Optimistic lock on the stage the page was rendered with.
   *
   * Without it this is a read-then-write: two near-simultaneous changes (a
   * double-click before the select disables, or two open tabs) both read the
   * same starting stage and the later UPDATE wins outright — while
   * `applications_log_stage_change` still records BOTH as history, so the
   * stage-history string ends up describing a transition the row no longer
   * reflects.
   *
   * `expectedStage` comes from the rendered form. Falling back to the value
   * just read keeps older callers working, but that fallback is the racy path
   * and every caller in the app sends it.
   */
  const guardStage = (expectedStage || existing?.stage) as
    | Enums<"application_stage">
    | undefined;

  /*
   * An application on an employer's job with required items is made on the job page. For a card never applied for, the stages
   * that mean "applied" are refused here, and Rejected and Archived move it without making it one. Once the job has closed, a
   * card whose required items are already stored can still be marked; one without them cannot.
   */
  let appliedAt = existing?.applied_at ?? (stage === "saved" ? null : new Date().toISOString());
  if (existingError && existingError.code !== "PGRST116") return couldNotCheck(applicationId, existingError.message);
  if (existing && !existing.applied_at && existing.job_posting_id && stage !== "saved") {
    let form = await readApplicationForm(supabase, existing.job_posting_id);
    // A removed posting is hidden from seekers; its required items are read on the server so the same rule holds for it.
    if (form?.hidden) form = await readApplicationForm(createServiceRoleClient(), existing.job_posting_id);
    if (!form) return { status: "error", message: CHECK_FAILED };
    if (hasRequiredItems(form)) {
      let answered = false;
      if (!form.accepting) {
        const stored = await readStoredForm(supabase, applicationId);
        if (!stored) return { status: "error", message: CHECK_FAILED };
        answered = answersCover(form, stored) && responseCovers(form, stored);
      }
      if (!answered) {
        if (APPLIED_STAGES.has(stage)) return { status: "error", message: form.accepting ? FORM_REQUIRED_MESSAGE : CLOSED_UNANSWERED_MESSAGE };
        appliedAt = null;
      }
    }
  }

  let query = supabase
    .from("applications")
    .update({ stage, applied_at: appliedAt })
    .eq("id", applicationId)
    .eq("user_id", userId);
  if (guardStage) query = query.eq("stage", guardStage);

  const { data: updated, error } = await query.select("id");

  if (error) {
    if (error.code === FORM_INCOMPLETE_ERROR_CODE) return { status: "error", message: FORM_REQUIRED_MESSAGE };
    // The stage-transition trigger (0037) raises check_violation when a hired
    // application is moved anywhere but archived. Surface it as itself rather
    // than as a generic failure.
    if (error.code === "23514" || /hired application/.test(error.message)) {
      return {
        status: "error",
        message:
          "A hired application can only be archived. Hired is final once you have the job, so the only move left is Archived if you no longer want it on your board.",
      };
    }
    console.error(`[tracker] stage update failed (application ${applicationId}): ${error.message}`);
    return { status: "error", message: "Couldn't update that application; nothing was changed. The error is in the server log." };
  }

  // Zero rows means the guard didn't match: someone else already moved this
  // entry, or it was deleted in another tab. Revalidating shows the truth
  // instead of leaving a stale select claiming otherwise.
  if (!updated?.length) {
    revalidatePath("/tracker");
    return { status: "idle" };
  }

  revalidatePath("/tracker");

  // M8's referral prompt hooks off this exact transition (build-prompt §2.5,
  // M8 spec §2/§5) — redirecting with the application id lets the Tracker
  // page show a one-time, personalized banner rather than a disruptive
  // interstitial. The credit-ledger side of "Hired" (if this application was
  // itself how the referred user got activated) is handled independently by
  // the applications_check_activation DB trigger — this redirect is purely
  // about prompting *this* user to refer someone, not about them having been
  // referred themselves.
  if (stage === "hired") {
    // Best-effort second channel for the exact same moment — see
    // sendHiredMomentEmail's own header for why this never throws and is
    // not gated on an email_preferences column. Awaited so the send is
    // actually attempted before the redirect fires (redirect() throws
    // internally as its own navigation mechanism, so nothing after this
    // line would run), but wrapped so a slow or failing send can never
    // delay or prevent the redirect the referral banner depends on.
    try {
      await sendHiredMomentEmail({ userId, applicationId });
    } catch (err) {
      console.error(`[tracker] sendHiredMomentEmail(${applicationId}) failed:`, err);
    }
    redirect(`/tracker?justHired=${applicationId}`);
  }
  return { status: "success" };
}

/**
 * Notes are saved via src/app/api/tracker/notes/route.ts, not a Server
 * Action here — see that file's comment for why: a transport failure on a
 * Server Action's POST is invisible to useActionState and uncatchable from a
 * caller-side wrapper.
 */
