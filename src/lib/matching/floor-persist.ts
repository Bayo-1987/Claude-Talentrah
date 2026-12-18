import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { MATCH_SCORE_FLOOR } from "@/lib/match-tier";
import { chunkInList } from "@/lib/supabase/in-list";

/**
 * MATCH-SCORES-FLOOR-1: what a score writer does with a score under the floor.
 *
 *   - A PROTECTED pair (the user has an `applications` row or an `auto_apply_queue` row for that job) keeps its row, written at the CURRENT
 *     score even when it is under the floor, and is never deleted. The employer's applicant list and Auto-Apply's confirm step read that row, so
 *     it must be there and it must be current.
 *   - An UNPROTECTED pair under the floor has NO row. If a writer has just re-scored it and an older row exists, that row is deleted: a stale 85
 *     must not outlive a new 55 (Auto-Apply's claim re-reads the stored score). The delete is for the pairs the writer has just re-scored and
 *     nothing else, in bounded id lists; there is no set-based "delete everything under the floor" here.
 *
 * The protected set is read per user in one place so the writers cannot disagree about it. If it cannot be read, NOTHING is dropped: every
 * pair is kept as before this change (the safe direction) and the failure is logged.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;
/** The most ids in one DELETE statement (the repo's own in-list batch is 200; this is the ceiling the plan sets). */
export const MAX_DELETE_IDS_PER_STATEMENT = 500;

async function pagedJobIds(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: Array<{ job_posting_id: string | null }> | null; error: { message: string } | null }>,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; error: string }> {
  const ids = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) return { ok: false, error: error.message };
    for (const r of data ?? []) if (r.job_posting_id) ids.add(r.job_posting_id);
    if (!data || data.length < PAGE) break;
  }
  return { ok: true, ids };
}

/** The postings this user has applied to or has in their Auto-Apply queue (any status). */
export async function loadProtectedJobIds(admin: Client, userId: string): Promise<{ ok: true; ids: Set<string> } | { ok: false; error: string }> {
  const apps = await pagedJobIds((from, to) =>
    admin.from("applications").select("job_posting_id").eq("user_id", userId).order("id").range(from, to),
  );
  if (!apps.ok) return apps;
  const queued = await pagedJobIds((from, to) =>
    admin.from("auto_apply_queue").select("job_posting_id").eq("user_id", userId).order("id").range(from, to),
  );
  if (!queued.ok) return queued;
  return { ok: true, ids: new Set([...apps.ids, ...queued.ids]) };
}

/** The postings this user currently has a stored score for. */
export async function loadStoredJobIds(admin: Client, userId: string): Promise<{ ok: true; ids: Set<string> } | { ok: false; error: string }> {
  return pagedJobIds((from, to) =>
    admin.from("match_scores").select("job_posting_id").eq("user_id", userId).order("job_posting_id").range(from, to),
  );
}

export interface FloorSplit<T> {
  /** Written: at or above the floor, or protected. */
  keep: T[];
  /** Under the floor and not protected: NOT written; an existing row for it is stale. */
  drop: T[];
}

export async function splitByFloor<T extends { job: { id: string }; score: number }>(
  admin: Client,
  userId: string,
  scored: T[],
  tag = "matching",
): Promise<FloorSplit<T>> {
  const below = scored.filter((s) => s.score < MATCH_SCORE_FLOOR);
  if (below.length === 0) return { keep: scored, drop: [] };
  const protectedSet = await loadProtectedJobIds(admin, userId);
  if (!protectedSet.ok) {
    console.error(`[${tag}] could not read protected pairs for ${userId}; keeping every score this time: ${protectedSet.error}`);
    return { keep: scored, drop: [] };
  }
  const keep: T[] = [];
  const drop: T[] = [];
  for (const s of scored) {
    if (s.score >= MATCH_SCORE_FLOOR || protectedSet.ids.has(s.job.id)) keep.push(s);
    else drop.push(s);
  }
  return { keep, drop };
}

/**
 * Deletes the stored rows of pairs the writer has JUST re-scored under the floor. Reads which of them have a row first (one paged read of the
 * user's stored ids, normally a handful after the first pass), then deletes only those, `chunkInList` ids per statement and never more than
 * MAX_DELETE_IDS_PER_STATEMENT.
 */
export async function deleteRescoredBelowFloor(
  admin: Client,
  userId: string,
  jobIds: string[],
  tag = "matching",
): Promise<{ ok: boolean; deleted: number }> {
  if (jobIds.length === 0) return { ok: true, deleted: 0 };
  const stored = await loadStoredJobIds(admin, userId);
  if (!stored.ok) {
    console.error(`[${tag}] could not read stored scores for ${userId} to clear stale rows: ${stored.error}`);
    return { ok: false, deleted: 0 };
  }
  const present = jobIds.filter((id) => stored.ids.has(id));
  let deleted = 0;
  for (const chunk of chunkInList(present, Math.min(200, MAX_DELETE_IDS_PER_STATEMENT))) {
    const { error, count } = await admin
      .from("match_scores")
      .delete({ count: "exact" })
      .eq("user_id", userId)
      .in("job_posting_id", chunk);
    if (error) {
      console.error(`[${tag}] could not delete ${chunk.length} stale score(s) for ${userId}: ${error.message}`);
      return { ok: false, deleted };
    }
    deleted += count ?? chunk.length;
  }
  return { ok: true, deleted };
}
