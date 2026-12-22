import type { Tables } from "@/lib/supabase/types";

// Pick, not the full row: the index reads the first three fields only
// (structured_jd stays in the type because every caller's rows carry it).
// Narrowed from a full-row Omit<> so the jobs feed's lightweight
// board-aggregate query (jobs/page.tsx's boardAggregateQuery, added for
// Recent-tab pagination) can build this index too, without fetching a full
// FEED_COLUMNS row per posting just to list titles/companies/locations. A
// Pick only widens what's ACCEPTED, so every existing caller passing a full
// row keeps typing fine.
type JobPosting = Pick<Tables<"job_postings">, "title" | "company_name" | "location" | "structured_jd">;

/**
 * Typeahead suggestions for the feed's search field.
 *
 * ── WHY THE WHOLE INDEX SHIPS TO THE BROWSER ──────────────────────────────
 *
 * The feed already fetches every open posting — there is no pagination — so
 * the values a suggestion could offer are all in hand on the server. Measured
 * against the 155 open postings in production: 123 distinct titles, 13
 * companies, ~50 atomic locations, about 5KB of distinct strings before
 * compression. That is smaller than one job card's markup.
 *
 * Shipping it means filtering happens locally, which means there is no network
 * round trip per keystroke, which means THERE IS NO DEBOUNCE. Debounce exists
 * to protect a request; with no request there is nothing to protect and a
 * delay is just latency someone chose to add. This matters more than usual for
 * this project's market — low-end Android on expensive data — where the
 * alternative is a request per keystroke.
 *
 * Same caveat as searchJobs and the skill facet: this stops being true if the
 * board grows enough to need paging. At that point the index moves behind a
 * route and a debounce becomes correct. INDEX_CAP_PER_KIND bounds the payload
 * until then rather than letting it grow silently.
 *
 * ── WHAT A COUNT IS ───────────────────────────────────────────────────────
 *
 * A count is the number of postings whose OWN title, company or location part
 * is the value, compared after lowercasing; a posting counts once for a value
 * however often it repeats it.
 *
 * It is NOT the number of results a search for the value returns, which can be
 * larger: "Lagos, Nigeria" is also inside "Remote, Lagos, Nigeria", and a
 * title can be inside a longer title. It used to be exactly the substring
 * match, computed by scanning every posting once for every distinct value.
 * That work grew with postings × values and took most of the feed's response
 * time once the board reached thousands of rows (FEED-LATENCY-1).
 */

export type SuggestionKind = "title" | "company" | "location";

export interface Suggestion {
  kind: SuggestionKind;
  value: string;
  /** Postings whose own field of this kind is the value (see WHAT A COUNT IS). */
  count: number;
}

/**
 * A ceiling on the shipped payload, not a product decision. Today's board
 * produces 123 titles, so nothing is dropped; this exists so a board that
 * grows tenfold does not silently grow the page with it.
 */
const INDEX_CAP_PER_KIND = 200;

/**
 * Locations arrive as "A; B; C" for roles open in several places. Split, since
 * the joined string is not a thing anyone would search for.
 */
function locationParts(location: string | null): string[] {
  if (!location) return [];
  return location
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

const KINDS: readonly SuggestionKind[] = ["title", "company", "location"];

export function buildSuggestionIndex(
  jobs: JobPosting[],
  opts: { onDistinctValues?: (count: number) => void } = {},
): Suggestion[] {
  /* Per kind: the values to list, as written, and how many postings carry each one, by its lowercased form. One pass over the postings. */
  const values: Record<SuggestionKind, Set<string>> = { title: new Set(), company: new Set(), location: new Set() };
  const postings: Record<SuggestionKind, Map<string, number>> = { title: new Map(), company: new Map(), location: new Map() };

  const add = (kind: SuggestionKind, own: string[]) => {
    const counted = new Set<string>();
    for (const value of own) {
      values[kind].add(value);
      const key = value.toLowerCase();
      if (counted.has(key)) continue;
      counted.add(key);
      postings[kind].set(key, (postings[kind].get(key) ?? 0) + 1);
    }
  };

  for (const job of jobs) {
    const title = job.title?.trim();
    const company = job.company_name?.trim();
    add("title", title ? [title] : []);
    add("company", company ? [company] : []);
    add("location", locationParts(job.location));
  }

  opts.onDistinctValues?.(values.title.size + values.company.size + values.location.size);

  const out: Suggestion[] = [];
  for (const kind of KINDS) {
    const scored: Suggestion[] = [...values[kind]].map((value) => ({ kind, value, count: postings[kind].get(value.toLowerCase()) ?? 0 }));
    // The order: more postings first, then alphabetical, then by character code, so it never depends on the order the rows arrived in.
    scored.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    out.push(...scored.slice(0, INDEX_CAP_PER_KIND));
  }
  return out;
}

/** How many rows the untyped list shows, and of what. */
const DEFAULT_LOCATIONS = 4;
const DEFAULT_TITLES = 2;

/**
 * The list shown on focus, before anything is typed.
 *
 * Locations and a couple of titles, computed live from the current board —
 * NOT recent searches. Nothing about the visitor is stored anywhere, no
 * localStorage: job hunting is confidential (the build prompt's
 * private-by-default stance) and this market skews toward shared and borrowed
 * devices, where a persisted "recent searches" list quietly tells the next
 * person you are looking. A live board summary is as useful and leaks nothing.
 *
 * NO COMPANIES HERE, deliberately. One employer is 131 of the 155 open
 * postings, so a top-companies list is that employer plus noise, and it would
 * read as an advert rather than as navigation.
 *
 * Honest limitation: with the board as it stands the top titles are narrow and
 * employer-specific ("Data Analyst - Fraud"), because most titles occur once.
 * That is a description of the current supply rather than a fault in the
 * ranking, and it improves on its own as the board diversifies.
 */
export function defaultSuggestions(index: Suggestion[]): Suggestion[] {
  const byKind = (kind: SuggestionKind, n: number) =>
    index.filter((s) => s.kind === kind).slice(0, n);
  return [...byKind("location", DEFAULT_LOCATIONS), ...byKind("title", DEFAULT_TITLES)];
}

const MAX_PER_GROUP = 5;
const MAX_TOTAL = 10;

/**
 * Matches for what has been typed, ranked prefix-first.
 *
 * A prefix match is what someone typing expects to see; a substring match is a
 * bonus. "eng" should lead with "Engineering Manager" rather than with
 * "Principal Generalist Engineer", even where the latter matches more
 * postings.
 *
 * The total cap is filled round-robin across the three groups rather than by
 * truncating the tail, so a query matching six titles cannot push locations
 * off the list entirely — with 5-per-group and 10 total, straight truncation
 * would leave the third group with nothing to show.
 */
export function filterSuggestions(index: Suggestion[], query: string): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const groups: Record<SuggestionKind, Suggestion[]> = { title: [], company: [], location: [] };

  for (const s of index) {
    const value = s.value.toLowerCase();
    const prefix = value.startsWith(q);
    if (!prefix && !value.includes(q)) continue;
    groups[s.kind].push(s);
  }

  for (const kind of ["title", "company", "location"] as const) {
    groups[kind].sort((a, b) => {
      const aPrefix = a.value.toLowerCase().startsWith(q) ? 0 : 1;
      const bPrefix = b.value.toLowerCase().startsWith(q) ? 0 : 1;
      return aPrefix - bPrefix || b.count - a.count || a.value.localeCompare(b.value);
    });
    groups[kind] = groups[kind].slice(0, MAX_PER_GROUP);
  }

  const picked: Suggestion[] = [];
  for (let rank = 0; rank < MAX_PER_GROUP && picked.length < MAX_TOTAL; rank++) {
    for (const kind of ["title", "company", "location"] as const) {
      if (picked.length >= MAX_TOTAL) break;
      const s = groups[kind][rank];
      if (s) picked.push(s);
    }
  }
  return picked;
}

/** Display order for the rendered groups; fixed, so the list never reshuffles. */
export const GROUP_ORDER: readonly SuggestionKind[] = ["title", "company", "location"] as const;

export const GROUP_LABEL: Record<SuggestionKind, string> = {
  title: "Titles",
  company: "Companies",
  location: "Locations",
};
