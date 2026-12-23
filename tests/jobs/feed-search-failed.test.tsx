/**
 * SEARCH-FAIL-MESSAGE-1: a search that did not finish says so. Before this, a failed search_job_postings call (a statement timeout, say) was drawn as an empty
 * result, "No jobs match these filters right now", which tells the reader there is nothing to find.
 *
 * The real page function is run over an in-memory database client (plain automocks, no hand-written factories). The inline snapshots of the "[feed-timing]" line
 * were written by the page BEFORE the message was added, so they pin that the line did not move. Every name and address here is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/server");
vi.mock("next/headers");
vi.mock("@/lib/supabase/server");
vi.mock("@/lib/supabase/service-role");
vi.mock("@/lib/auth/require-user");
vi.mock("@/lib/auto-apply/queue");
vi.mock("@/lib/jobs/country-events");

import { after } from "next/server";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getOptionalUser, requireUser } from "@/lib/auth/require-user";
import JobsPage from "@/app/(app)/jobs/(feed)/page";
import { JobCard } from "@/components/jobs/job-card";

const FAILED = "Search didn't finish. Please try again.";
const NOTHING = "No jobs match these filters right now — try clearing them.";
const NOTHING_IN_GHANA = "No jobs in Ghana or remote match these filters right now — showing roles from elsewhere below.";

const NOW = new Date("2026-12-20T12:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";
const RESUME = { skills: ["TypeScript", "SQL", "React"], experience: [], education: [], contact: {}, summary: "" };

type Row = Record<string, unknown> & { id: string };
const BOARD: Row[] = Array.from({ length: 30 }, (_, i) => ({
  id: `job-${String(i).padStart(4, "0")}`,
  posted_at: new Date(NOW.getTime() - i * 3_600_000).toISOString(),
  title: ["Zebrafinch Engineer", "Quillwort Analyst", "Marmalade Designer"][i % 3],
  company_name: ["Umbrella Orchard", "Copper Lantern"][i % 2],
  location: ["Lagos, Nigeria", "Accra, Ghana", "Remote"][i % 3],
  external_source: null,
  work_type: i % 3 === 2 ? "remote" : "onsite",
  seniority: null,
  jd_skills: ["typescript", "sql"],
}));
const fullRow = (r: Row) => ({ ...r, source_type: "external", organization_id: null, structured_jd: { skills: r.jd_skills }, description: "d" });

type Answer = { data: unknown; error: { code?: string; message: string } | null };
const TIMED_OUT: Answer = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
const FOUND_NOTHING: Answer = { data: [], error: null };
const FOUND: Answer = { data: BOARD.slice(0, 5).map(fullRow), error: null };

let searchAnswer: Answer;
let board: Row[];
let rpcCalls: string[] = [];

function fakeClient() {
  const answer = (table: string, select: string, range: [number, number] | null, ids: string[] | null) => {
    if (table === "resumes") return { structured_content: RESUME };
    if (table === "auto_apply_settings") return { enabled: false };
    if (table !== "job_postings") return [];
    if (select.includes("jd_skills")) return range ? board.slice(range[0], range[1] + 1) : board;
    return (ids ? board.filter((r) => ids.includes(r.id)) : board.slice(0, 24)).map(fullRow);
  };
  const builder = (table: string) => {
    let select = "";
    let range: [number, number] | null = null;
    let ids: string[] | null = null;
    let single = false;
    const b: Record<string, unknown> = {};
    for (const m of ["eq", "neq", "gte", "lte", "gt", "lt", "or", "is", "not", "order", "limit", "upsert", "insert", "update", "delete"]) b[m] = () => b;
    b.select = (s: string) => ((select = s ?? ""), b);
    b.range = (from: number, to: number) => ((range = [from, to]), b);
    b.in = (column: string, values: string[]) => (column === "id" && (ids = values), b);
    b.maybeSingle = () => ((single = true), b);
    b.single = b.maybeSingle;
    b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      const data = answer(table, select, range, ids);
      return Promise.resolve({ data: single && Array.isArray(data) ? (data[0] ?? null) : data, error: null, count: 0 }).then(ok, bad);
    };
    return b;
  };
  return {
    from: builder,
    rpc: (name: string) => {
      rpcCalls.push(name);
      if (name === "search_job_postings") return Promise.resolve(searchAnswer);
      if (name === "promoted_jobs") return Promise.resolve({ data: [{ job_posting_id: "job-0007", campaign_id: "campaign-1", match_score: 90 }], error: null });
      return Promise.resolve({ data: [], error: null });
    },
  };
}

let afterCallbacks: Array<() => unknown> = [];
let lines: string[] = [];
let errors: unknown[][] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  searchAnswer = TIMED_OUT;
  board = BOARD;
  rpcCalls = [];
  afterCallbacks = [];
  lines = [];
  errors = [];
  vi.mocked(after).mockImplementation((task) => void afterCallbacks.push(task as () => unknown));
  vi.mocked(headers).mockResolvedValue(new Headers({ host: "talentrah.test" }) as never);
  vi.mocked(createClient).mockImplementation(async () => fakeClient() as never);
  vi.mocked(createServiceRoleClient).mockImplementation(() => fakeClient() as never);
  vi.mocked(getOptionalUser).mockResolvedValue({ user: { id: USER } } as never);
  vi.mocked(requireUser).mockResolvedValue({ user: { id: USER }, profile: { first_name: "Ada", country: "Nigeria" } } as never);
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => void lines.push(String(args[0])));
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function request(params: Record<string, string>) {
  const tree = await JobsPage({ searchParams: Promise.resolve(params) });
  for (const run of afterCallbacks.splice(0)) await run();
  return tree;
}

type Element = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };
function elements(node: unknown, out: Element[] = []): Element[] {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node as Element);
    elements((node as Element).props.children, out);
  }
  return out;
}
const text = (node: unknown): string =>
  Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node && typeof node === "object" && "props" in node ? text((node as Element).props.children) : "";
const paragraphs = (tree: unknown) => elements(tree).filter((e) => e.type === "p").map((e) => text(e));
const cardCount = (tree: unknown) => elements(tree).filter((e) => e.type === JobCard).length;

/* Every tab that calls the search. */
const SEARCHES: Array<[string, Record<string, string>]> = [
  ["recommended", { q: "analyst" }],
  ["external", { tab: "external", q: "analyst" }],
  ["recent", { tab: "recent", q: "analyst" }],
  ["recommended with a country", { q: "analyst", country: "Ghana" }],
  ["external with a country", { tab: "external", q: "analyst", country: "Ghana" }],
  ["recent with a country", { tab: "recent", q: "analyst", country: "Ghana" }],
];

describe("a search that did not finish says so", () => {
  it.each(SEARCHES)("%s: the message, and neither 'no jobs' line", async (_name, params) => {
    const tree = await request(params);
    expect(rpcCalls).toContain("search_job_postings");
    expect(paragraphs(tree).filter((p) => p === FAILED)).toHaveLength(1);
    expect(text(tree)).not.toContain("No jobs match these filters");
    expect(text(tree)).not.toContain("No jobs in ");
    expect(cardCount(tree)).toBe(0);
  });

  it.each([
    ["a permission error", { code: "42501", message: "permission denied for function search_job_postings" }],
    ["a network failure", { message: "TypeError: fetch failed" }],
  ])("the same message for %s", async (_name, error) => {
    searchAnswer = { data: null, error };
    expect(paragraphs(await request({ q: "analyst" }))).toContain(FAILED);
  });

  it("still logs the error it was given", async () => {
    await request({ q: "analyst" });
    expect(errors).toContainEqual(["[jobs] full-text search failed:", TIMED_OUT.error]);
  });
});

describe("what stays as it was", () => {
  it("a search that really found nothing: today's line, not the message", async () => {
    searchAnswer = FOUND_NOTHING;
    const tree = await request({ tab: "external", q: "analyst" });
    expect(paragraphs(tree)).toContain(NOTHING);
    expect(text(tree)).not.toContain(FAILED);
  });

  it("a search that really found nothing, with a country: both of today's lines", async () => {
    searchAnswer = FOUND_NOTHING;
    const tree = await request({ q: "analyst", country: "Ghana" });
    expect(paragraphs(tree)).toContain(NOTHING_IN_GHANA);
    expect(paragraphs(tree)).toContain(NOTHING);
    expect(text(tree)).not.toContain(FAILED);
  });

  it("a successful search shows its cards and no message", async () => {
    searchAnswer = FOUND;
    const tree = await request({ tab: "external", q: "analyst" });
    expect(cardCount(tree)).toBe(5);
    expect(text(tree)).not.toContain(FAILED);
    expect(text(tree)).not.toContain("No jobs match");
  });

  it("a load with no search term never calls the search and shows the board", async () => {
    const tree = await request({ tab: "external" });
    expect(rpcCalls).not.toContain("search_job_postings");
    expect(cardCount(tree)).toBeGreaterThan(0);
    expect(text(tree)).not.toContain(FAILED);
  });

  it("an empty board with no search term keeps today's line", async () => {
    board = [];
    const tree = await request({ tab: "external" });
    expect(paragraphs(tree)).toContain(NOTHING);
    expect(text(tree)).not.toContain(FAILED);
  });

  it("the saved tab searches its own rows, never the search, and keeps its own line", async () => {
    const tree = await request({ tab: "saved", q: "analyst" });
    expect(rpcCalls).not.toContain("search_job_postings");
    expect(paragraphs(tree)).toContain("No saved jobs yet — tap the heart icon on a job to save it here.");
    expect(text(tree)).not.toContain(FAILED);
  });
});

describe("the [feed-timing] line keeps its fields and values", () => {
  const line = () => {
    const written = lines.filter((l) => l.startsWith("[feed-timing] "));
    expect(written).toHaveLength(1);
    const fields = JSON.parse(written[0].slice("[feed-timing] ".length)) as Record<string, unknown>;
    for (const key of Object.keys(fields)) if (key.endsWith("_ms")) fields[key] = typeof fields[key];
    return fields;
  };

  it("for a search that did not finish", async () => {
    await request({ tab: "external", q: "analyst" });
    expect(line()).toMatchInlineSnapshot(`
      {
        "cards_and_suggestions_json_bytes": 469,
        "cards_rendered": 0,
        "chunks": 1,
        "distinct_values": 8,
        "first_reads_wall_ms": "number",
        "has_country_filter": false,
        "has_search": true,
        "index_ms": "number",
        "page": 1,
        "page_reads_wall_ms": "number",
        "resume_skill_count": 3,
        "rows_read": 30,
        "score_ms": "number",
        "sort_ms": "number",
        "start_to_first_read_ms": "number",
        "tab": "external",
        "total_ms": "number",
        "window_fetch_ms": "number",
        "window_size": 0,
      }
    `);
  });

  it("for a search that found something", async () => {
    searchAnswer = FOUND;
    await request({ tab: "external", q: "analyst" });
    expect(line()).toMatchInlineSnapshot(`
      {
        "cards_and_suggestions_json_bytes": 3697,
        "cards_rendered": 5,
        "chunks": 1,
        "distinct_values": 8,
        "first_reads_wall_ms": "number",
        "has_country_filter": false,
        "has_search": true,
        "index_ms": "number",
        "page": 1,
        "page_reads_wall_ms": "number",
        "resume_skill_count": 3,
        "rows_read": 30,
        "score_ms": "number",
        "sort_ms": "number",
        "start_to_first_read_ms": "number",
        "tab": "external",
        "total_ms": "number",
        "window_fetch_ms": "number",
        "window_size": 5,
      }
    `);
  });
});
