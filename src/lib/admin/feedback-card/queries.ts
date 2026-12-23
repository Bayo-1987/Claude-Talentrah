import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * The feedback card's answers for /admin/ratings (FEEDBACK-WIDGET-1). The caller must have passed the admin guard: this reads with the service role.
 *
 * THE AUTHOR IS NOT FETCHED, for the reason the feedback triage queue gives: with no user id selected there is no identity on the page to leak.
 */
export const RATINGS_PAGE_SIZE = 50;
const COLUMNS = "id, rating, comment, route, role, plan, device_class, created_at";

export interface FeedbackCardRow {
  id: string;
  rating: number;
  comment: string | null;
  route: string;
  role: string;
  plan: string;
  device_class: string;
  created_at: string;
}

export interface FeedbackCardPage {
  rows: FeedbackCardRow[];
  counts: Record<1 | 2 | 3 | 4 | 5, number>;
  total: number;
  page: number;
  pageCount: number;
}

export async function listFeedbackCardResponses(requested: number): Promise<FeedbackCardPage> {
  const supabase = createServiceRoleClient();
  const counted = await Promise.all(
    ([1, 2, 3, 4, 5] as const).map(async (rating) => {
      const { count, error } = await supabase.from("feedback_card_responses").select("id", { count: "exact", head: true }).eq("rating", rating);
      if (error) throw error;
      return [rating, count ?? 0] as const;
    }),
  );
  const counts = Object.fromEntries(counted) as FeedbackCardPage["counts"];
  const total = counted.reduce((n, [, c]) => n + c, 0);
  const pageCount = Math.max(1, Math.ceil(total / RATINGS_PAGE_SIZE));
  // Clamped against the count: PostgREST refuses a range that starts past the last row.
  const page = Number.isFinite(requested) ? Math.min(Math.max(1, Math.trunc(requested)), pageCount) : 1;
  const from = (page - 1) * RATINGS_PAGE_SIZE;
  const { data, error } = await supabase
    .from("feedback_card_responses")
    .select(COLUMNS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, from + RATINGS_PAGE_SIZE - 1);
  if (error) throw error;
  return { rows: total === 0 ? [] : ((data ?? []) as FeedbackCardRow[]), counts, total, page, pageCount };
}
