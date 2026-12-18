import { MATCH_SCORE_FLOOR } from "@/lib/match-tier";

/**
 * What the `match_score_coverage` marker (0287) must agree with before the refresh may skip a user's pairs without looking at them.
 *
 * `MATCH_SCORING_FORMULA_VERSION` is the version of "how a score is made": bump it whenever `computeMatchScore` (score.ts, role-fit.ts,
 * resume-skills.ts) changes in a way that can move a score. The floor is folded in below, so changing `MATCH_SCORE_FLOOR` resets every user
 * on its own: a pair skipped at the old floor must be looked at again at a lower one.
 *
 * Every marker stores the value it was written under; a marker with any other value counts as "not covered" and that user is evaluated once
 * more, then stamped again. A reset is therefore one constant, never a bulk write.
 */
export const MATCH_SCORING_FORMULA_VERSION = 1;

export const MATCH_COVERAGE_VERSION = MATCH_SCORING_FORMULA_VERSION * 1000 + MATCH_SCORE_FLOOR;

/**
 * How far BEFORE the run's snapshot the marker's `scored_through` is set. A posting stamp is `now()` at the start of the transaction that wrote
 * it, so a transaction that began before the snapshot and committed after the board was read carries a stamp earlier than the snapshot yet is
 * not on the board the run saw. Without a margin that posting would look "covered" and never be scored. Five minutes is far longer than any
 * ingest write; the cost is that postings stamped in the last five minutes before a run are looked at again by the next one (an insert-if-absent
 * write, so nothing is overwritten).
 */
export const COVERAGE_SAFETY_MARGIN_MS = 5 * 60_000;
