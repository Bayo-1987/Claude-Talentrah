import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { MATCH_SCORE_FLOOR } from "@/lib/match-tier";
import { IN_LIST_BATCH_SIZE, chunkInList } from "@/lib/supabase/in-list";

/**
 * MATCH-SCORES-FLOOR-1: what a score writer does with a score under the floor.
 *
 *   - A PROTECTED pair (the user has an `applications` row or an `auto_apply_queue` row for that job) keeps its row, written at the CURRENT
 *     score even when it is under the floor, and is never deleted. The employer's applicant list and Auto-Apply's confirm step read that row, so
 *     it must be there and it must be current.
 *   - An UNPROTECTED pair under the floor has NO row. If a writer has just re-scored it, any older row is deleted BY KEY (user and job ids): a
 *     stale 85 must not outlive a new 55 (Auto-Apply's claim re-reads the stored score). The user's stored ids are never read, so what a write
 *     sends does not grow with what is already stored. There is no set-based "delete everything under the floor" here.
 *
 * The protected set is read per user in one place so the writers cannot disagree about it: one read of each table, by user only, with an exact
 * count. If either read errors, or returns fewer rows than it counted, the set is INCOMPLETE and nothing is deleted. Nothing under the floor is
 * written either, except for the pairs already known to be protected.
 */

type Client = SupabaseClient<Database>;

/** The most ids in one DELETE statement: every id travels in the request URL. */
export const MAX_DELETE_IDS_PER_STATEMENT = IN_LIST_BATCH_SIZE;
/** The most DELETE statements one write sends. Pairs beyond it keep their old row until a later write. */
export const MAX_DELETE_STATEMENTS = 10;

export interface ProtectedPairs {
  /** The protected job ids that were read. */
  ids: Set<string>;
  /** false: a read failed or was cut short, so a job id missing from `ids` is not known to be unprotected. */
  complete: boolean;
  error?: string;
}

/** The postings this user has applied to or has in their Auto-Apply queue (any status). Two reads, whatever the user has stored. */
export async function loadProtectedJobIds(admin: Client, userId: string): Promise<ProtectedPairs> {
  const ids = new Set<string>();
  const problems: string[] = [];
  const read = async (table: "applications" | "auto_apply_queue") => {
    try {
      const { data, count, error } = await admin.from(table).select("job_posting_id", { count: "exact" }).eq("user_id", userId);
      if (error) {
        problems.push(`${table}: ${error.message}`);
        return;
      }
      for (const row of data ?? []) if (row.job_posting_id) ids.add(row.job_posting_id);
      // Compared with the count, not with a row limit: the API cuts an answer off at its own limit without saying so.
      if (count === null || count > (data ?? []).length) problems.push(`${table}: ${(data ?? []).length} of ${count ?? "an unknown number of"} rows returned`);
    } catch (err) {
      problems.push(`${table}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  await Promise.all([read("applications"), read("auto_apply_queue")]);
  return problems.length === 0 ? { ids, complete: true } : { ids, complete: false, error: problems.join("; ") };
}

export interface FloorSplit<T> {
  /** Written: at or above the floor, or protected. */
  keep: T[];
  /** Under the floor and known not to be protected: NOT written; an existing row for it is stale. */
  drop: T[];
}

export async function splitByFloor<T extends { job: { id: string }; score: number }>(
  admin: Client,
  userId: string,
  scored: T[],
  tag = "matching",
): Promise<FloorSplit<T>> {
  if (scored.every((s) => s.score >= MATCH_SCORE_FLOOR)) return { keep: scored, drop: [] };
  const protectedPairs = await loadProtectedJobIds(admin, userId);
  if (!protectedPairs.complete) {
    console.error(`[${tag}] could not read every protected pair for ${userId}; deleting nothing this time: ${protectedPairs.error}`);
  }
  const keep: T[] = [];
  const drop: T[] = [];
  for (const s of scored) {
    if (s.score >= MATCH_SCORE_FLOOR || protectedPairs.ids.has(s.job.id)) keep.push(s);
    else if (protectedPairs.complete) drop.push(s);
  }
  return { keep, drop };
}

/**
 * Deletes, by key, any stored row of pairs the writer has JUST re-scored under the floor: at most MAX_DELETE_IDS_PER_STATEMENT ids per
 * statement and MAX_DELETE_STATEMENTS statements. A failure is logged and reported, never thrown.
 */
export async function deleteRescoredBelowFloor(
  admin: Client,
  userId: string,
  jobIds: string[],
  tag = "matching",
): Promise<{ ok: boolean; deleted: number }> {
  const chunks = chunkInList(jobIds, MAX_DELETE_IDS_PER_STATEMENT);
  if (chunks.length > MAX_DELETE_STATEMENTS) {
    console.warn(`[${tag}] ${jobIds.length} pairs under the floor for ${userId}; only the first ${MAX_DELETE_STATEMENTS * MAX_DELETE_IDS_PER_STATEMENT} are cleared this time`);
  }
  let deleted = 0;
  for (const chunk of chunks.slice(0, MAX_DELETE_STATEMENTS)) {
    try {
      const { error, count } = await admin
        .from("match_scores")
        .delete({ count: "exact" })
        .eq("user_id", userId)
        .in("job_posting_id", chunk);
      if (error) {
        console.error(`[${tag}] could not delete ${chunk.length} stale score(s) for ${userId}: ${error.message}`);
        return { ok: false, deleted };
      }
      deleted += count ?? 0;
    } catch (err) {
      console.error(`[${tag}] could not delete ${chunk.length} stale score(s) for ${userId}: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, deleted };
    }
  }
  return { ok: true, deleted };
}
