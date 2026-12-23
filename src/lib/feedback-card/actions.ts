"use server";

import { consumeRateLimit } from "@/lib/api/rate-limit";
import { isOrganisationMember } from "@/lib/auth/organization-member";
import { isFeatureEnabled } from "@/lib/flags/read";
import { getActivePass } from "@/lib/passes/entitlement";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { feedbackCardInputSchema } from "./input-schema";
import type { FeedbackCardInput, FeedbackCardResult } from "./types";

const FAILED: FeedbackCardResult = { ok: false, reason: "failed" };

/**
 * The only write path for the feedback card (the table has no client grant). In order: the flag, the input, who is asking, the daily limit, then the row, with the
 * account type and plan derived here and never taken from the browser. A refusal says only "rate_limited" or "failed"; the database's words stay in the log.
 */
export async function submitFeedbackCardAction(input: FeedbackCardInput): Promise<FeedbackCardResult> {
  if (!(await isFeatureEnabled("feedback_card"))) return FAILED;
  const parsed = feedbackCardInputSchema.safeParse(input);
  if (!parsed.success) return FAILED;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return FAILED;

  const limit = await consumeRateLimit(user.id, "feedbackCard");
  if (!limit.allowed) return { ok: false, reason: "rate_limited" };

  const [member, pass] = await Promise.all([isOrganisationMember(user.id), getActivePass(user.id)]);
  const { error } = await createServiceRoleClient().from("feedback_card_responses").insert({
    user_id: user.id,
    rating: parsed.data.rating,
    comment: parsed.data.comment,
    route: parsed.data.route,
    role: member ? "employer" : "seeker",
    plan: pass?.name ?? "Free",
    device_class: parsed.data.device,
  });
  if (error) {
    console.error("[feedback-card:insert]", error.message);
    return FAILED;
  }
  return { ok: true };
}
