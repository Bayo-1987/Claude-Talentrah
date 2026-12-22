/**
 * TEMPORARY (FEED-LATENCY-1 phase 1): one measurement line per signed-in ranked /jobs request, to find where its seconds go. It changes nothing the reader sees.
 *
 * TO REMOVE, in one commit: this file, tests/jobs/feed-timing.test.tsx with its snapshot, every `timing` line in (feed)/page.tsx, and the `onRequest` and `onScored`
 * callbacks in feed-window.ts.
 *
 * NUMBERS, BOOLEANS AND THE TAB'S NAME ONLY: no ids, no titles, no search or filter text. A clock, a measure or a logger that throws is swallowed here: the value
 * reads null or the line is not written, and the request is untouched.
 */

type Span = "first_reads_wall_ms" | "window_fetch_ms" | "score_ms" | "sort_ms" | "index_ms" | "page_reads_wall_ms";
/** Milliseconds from the start of the handler to this point. */
type Stamp = "start_to_first_read_ms" | "total_ms";

export interface FeedTimingCounts {
  tab: string;
  hasSearch: boolean;
  hasCountryFilter: boolean;
  page: number;
  /** Rows the window read returned. */
  rowsRead: number;
  /** Rows handed to scoring: the window after the country filter, or the search results. */
  windowSize: number;
  resumeSkillCount: number;
  cardsRendered: number;
  /** Distinct titles, companies and location parts in the suggestion index's input, before its per-kind cap. */
  distinctValues: number;
}

export function startFeedTiming() {
  const now = (): number | null => {
    try {
      const at = performance.now();
      return Number.isFinite(at) ? at : null;
    } catch {
      return null;
    }
  };
  const since = (from: number | null): number | null => {
    const at = now();
    return from === null || at === null ? null : Math.round(at - from);
  };
  const start = now();
  const opened: Partial<Record<Span, number | null>> = {};
  const ms: Partial<Record<Span | Stamp, number | null>> = {};
  let chunks = 0;

  return {
    open(span: Span) {
      opened[span] = now();
    },
    close(span: Span) {
      ms[span] = since(opened[span] ?? null);
    },
    stamp(field: Stamp) {
      ms[field] = since(start);
    },
    /** One request of the window read. */
    chunk() {
      chunks += 1;
    },
    /**
     * Writes the line. `data` is measured here, not during the request (the page calls this from after()): the JSON size of the cards and the suggestion index,
     * an approximation of what the render is handed, not the size of the response.
     */
    write(counts: FeedTimingCounts, data: unknown) {
      try {
        let bytes: number | null = null;
        try {
          bytes = Buffer.byteLength(JSON.stringify(data), "utf8");
        } catch {
          bytes = null;
        }
        const line = {
          tab: counts.tab === "recommended" || counts.tab === "external" ? counts.tab : "other",
          has_search: counts.hasSearch,
          has_country_filter: counts.hasCountryFilter,
          page: counts.page,
          total_ms: ms.total_ms ?? null,
          start_to_first_read_ms: ms.start_to_first_read_ms ?? null,
          first_reads_wall_ms: ms.first_reads_wall_ms ?? null,
          window_fetch_ms: ms.window_fetch_ms ?? null,
          score_ms: ms.score_ms ?? null,
          sort_ms: ms.sort_ms ?? null,
          index_ms: ms.index_ms ?? null,
          page_reads_wall_ms: ms.page_reads_wall_ms ?? null,
          rows_read: counts.rowsRead,
          chunks,
          window_size: counts.windowSize,
          resume_skill_count: counts.resumeSkillCount,
          cards_rendered: counts.cardsRendered,
          cards_and_suggestions_json_bytes: bytes,
          distinct_values: counts.distinctValues,
        };
        console.info(`[feed-timing] ${JSON.stringify(line)}`);
      } catch {
        // A measurement is never worth a failed request.
      }
    },
  };
}
