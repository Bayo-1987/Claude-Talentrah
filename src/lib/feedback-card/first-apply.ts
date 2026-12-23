"use server";

import { createClient } from "@/lib/supabase/server";
import { FIRST_APPLY_START_AT } from "./start-date";

/**
 * Has this signed-in person applied to a job on Talentrah since the feedback card started? Derived from what is already recorded, so no apply path needs to know the
 * card exists: an `applications` row with `applied_at` set (this repo's "has applied" test, as in 0092 and 0215) and a job attached, which leaves out jobs typed into
 * the tracker by hand. Read-only, one row, with the person's own session, so row level security applies. Any failure answers no.
 */
export async function checkFirstApplyAction(): Promise<{ applied: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { applied: false };

  const { data, error } = await supabase
    .from("applications")
    .select("id")
    .eq("user_id", user.id)
    .not("job_posting_id", "is", null)
    .not("applied_at", "is", null)
    .gte("applied_at", FIRST_APPLY_START_AT)
    .limit(1);
  if (error) {
    console.error("[feedback-card] could not check for a first apply:", error.message);
    return { applied: false };
  }
  return { applied: data.length > 0 };
}
