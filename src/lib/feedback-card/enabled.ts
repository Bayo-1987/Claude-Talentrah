import "server-only";
import { cache } from "react";
import { isFeatureEnabled } from "@/lib/flags/read";

/**
 * Is the feedback card switched on (the `feedback_card` flag)? Wrapped like notifications/inbox/enabled.ts: one read per render, and it fails closed, so a missing row
 * or a failed read can never break a layout or show the card.
 */
export const feedbackCardEnabled = cache(async function feedbackCardEnabled(): Promise<boolean> {
  try {
    return await isFeatureEnabled("feedback_card");
  } catch {
    return false;
  }
});
