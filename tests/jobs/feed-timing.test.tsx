/**
 * FEED-LATENCY-1 phase 1 (measurement only): one "[feed-timing] {json}" line per signed-in ranked /jobs request, and nothing else different.
 *
 * The real page function is run over an in-memory database client (plain automocks, no hand-written factories) with 2,300 open postings, so the window is read in three
 * chunks. The returned element tree is what is compared: the cards in order with their scores, the paging line, the suggestion index and the country counts. The inline
 * snapshots were written by the page BEFORE the measurement was added, so they pin that the output did not move. Every name and address here is invented.
 *
 * TEMPORARY with the line it tests: see src/lib/jobs/feed-timing.ts.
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
import { FilterBar } from "@/components/jobs/filter-bar";
import { JobsPublicLanding } from "@/components/jobs/public-landing";

const NOW = new Date("2026-12-20T12:00:00Z");
const TITLES = ["Zebrafinch Engineer", "Quillwort Analyst", "Marmalade Designer", "Gossamer Product Manager", "Pelican Support Lead"];
const COMPANIES = ["Umbrella Orchard", "Copper Lantern", "Violet Harbour"];
const LOCATIONS = ["Lagos, Nigeria", "Accra, Ghana", "Berlin", "Remote"];
const SKILLS = ["typescript", "sql", "figma", "react", "python", "excel"];
const USER = "00000000-0000-4000-8000-000000000001";

type Row = Record<string, unknown> & { id: string };
/* Many rows share a title, a skill set and a posted_at, so there are real ties for the order to keep. */
const BOARD: Row[] = Array.from({ length: 2300 }, (_, i) => ({
  id: `job-${String(i).padStart(4, "0")}`,
  posted_at: new Date(NOW.getTime() - Math.floor(i / 100) * 86_400_000).toISOString(),
  title: TITLES[i % TITLES.length],
  company_name: COMPANIES[i % COMPANIES.length],
  location: LOCATIONS[i % LOCATIONS.length],
  external_source: null,
  work_type: i % 4 === 3 ? "remote" : "onsite",
  seniority: null,
  jd_skills: [SKILLS[i % 6], SKILLS[(i + 1) % 6], SKILLS[(i * 7) % 6]],
}));
const RESUME = { skills: ["TypeScript", "SQL", "React"], experience: [], education: [], contact: {}, summary: "" };

/** A PostgREST-like client: every filter returns the builder, and the table, the select list, `.range()` and `.in("id", ...)` decide the answer. */
function fakeClient() {
  const answer = (table: string, select: string, range: [number, number] | null, ids: string[] | null) => {
    if (table === "resumes") return { structured_content: RESUME };
    if (table === "auto_apply_settings") return { enabled: true };
    if (table !== "job_postings") return [];
    if (select.includes("jd_skills")) return range ? BOARD.slice(range[0], range[1] + 1) : BOARD;
    const rows = ids ? BOARD.filter((r) => ids.includes(r.id)) : BOARD.slice(0, 24);
    // Back in no particular order, as `in (...)` does.
    return [...rows].reverse().map((r) => ({ ...r, source_type: "external", organization_id: null, structured_jd: { skills: r.jd_skills }, description: "d" }));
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
    rpc: (name: string) =>
      Promise.resolve(
        name === "search_job_postings"
          ? { data: BOARD.slice(0, 40).map((r) => ({ ...r, source_type: "external", structured_jd: { skills: r.jd_skills }, description: "d" })), error: null }
          : name === "promoted_jobs"
            ? { data: [{ job_posting_id: "job-2222", campaign_id: "campaign-1", match_score: 90 }], error: null }
            : { data: [], error: null },
      ),
  };
}

let afterCallbacks: Array<() => unknown> = [];
let lines: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  afterCallbacks = [];
  lines = [];
  vi.mocked(after).mockImplementation((task) => void afterCallbacks.push(task as () => unknown));
  vi.mocked(headers).mockResolvedValue(new Headers({ host: "talentrah.test" }) as never);
  vi.mocked(createClient).mockImplementation(async () => fakeClient() as never);
  vi.mocked(createServiceRoleClient).mockImplementation(() => fakeClient() as never);
  vi.mocked(getOptionalUser).mockResolvedValue({ user: { id: USER } } as never);
  vi.mocked(requireUser).mockResolvedValue({ user: { id: USER }, profile: { first_name: "Ada", country: "Nigeria" } } as never);
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => void lines.push(String(args[0])));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Renders the request, then runs what the page deferred to after(). */
async function request(params: Record<string, string> = {}) {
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

/** What the reader gets: cards in order with score (* = sponsored), the paging line, suggestions and country counts. */
function output(tree: unknown) {
  const all = elements(tree);
  const bar = all.find((e) => e.type === FilterBar)!.props;
  const paging = all.map((e) => (e.type === "span" ? text(e) : "")).find((t) => t.startsWith("Page ")) ?? "";
  return {
    cards: all
      .filter((e) => e.type === JobCard)
      .map((e) => `${(e.props.job as { id: string }).id.slice(4)}:${e.props.score}${e.props.isSponsored ? "*" : ""}`)
      .join(" "),
    paging,
    suggestions: JSON.stringify(bar.searchIndex),
    countries: JSON.stringify([bar.countryCounts, bar.everyCountryCount]),
  };
}

const timing = () => lines.filter((l) => l.startsWith("[feed-timing] ")).map((l) => JSON.parse(l.slice("[feed-timing] ".length)) as Record<string, unknown>);

const FIELDS = [
  "tab", "has_search", "has_country_filter", "page",
  "total_ms", "start_to_first_read_ms", "first_reads_wall_ms", "window_fetch_ms", "score_ms", "sort_ms", "index_ms", "page_reads_wall_ms",
  "rows_read", "chunks", "window_size", "resume_skill_count", "cards_rendered", "cards_and_suggestions_json_bytes", "distinct_values",
];

const RANKED: Array<[string, Record<string, string>]> = [
  ["recommended, page 1", {}],
  ["recommended, page 3", { page: "3" }],
  ["external", { tab: "external" }],
  ["a country filter", { country: "Ghana" }],
  ["a search", { q: "analyst" }],
];

describe("the output is what it was before the measurement (order, scores, paging, suggestions, ties)", () => {
  it.each(RANKED)("%s", async (_name, params) => {
    expect(output(await request(params))).toMatchSnapshot();
  });
});

describe("one line per signed-in ranked request", () => {
  it.each(RANKED)("%s: exactly one, with every field and nothing else", async (_name, params) => {
    await request(params);
    expect(timing()).toHaveLength(1);
    expect(Object.keys(timing()[0])).toEqual(FIELDS);
  });

  it("is written after the response, not on it", async () => {
    await JobsPage({ searchParams: Promise.resolve({}) });
    expect(timing()).toHaveLength(0);
    for (const run of afterCallbacks.splice(0)) await run();
    expect(timing()).toHaveLength(1);
  });

  it("counts what was read, ranked and drawn", async () => {
    await request({});
    expect(timing()[0]).toMatchObject({ tab: "recommended", has_search: false, has_country_filter: false, page: 1, rows_read: 2300, chunks: 3, window_size: 2300, resume_skill_count: 3, cards_rendered: 24 });
    expect(timing()[0].cards_and_suggestions_json_bytes).toBeGreaterThan(1000);
    for (const field of FIELDS.filter((f) => f.endsWith("_ms"))) expect(timing()[0][field], field).toBeGreaterThanOrEqual(0);
  });

  it("says which tab, filters and page: a country filter narrows window_size, not rows_read", async () => {
    await request({ tab: "external", country: "Ghana", page: "3" });
    expect(timing()[0]).toMatchObject({ tab: "external", has_search: false, has_country_filter: true, page: 3, rows_read: 2300 });
    expect(timing()[0].window_size).toBeLessThan(2300);
  });

  it("a search reads the window but ranks the search results, and is page 1", async () => {
    await request({ q: "analyst" });
    expect(timing()[0]).toMatchObject({ has_search: true, page: 1, rows_read: 2300, chunks: 3, window_size: 40, cards_rendered: 40 });
  });

  it("carries numbers, booleans and a tab name only: no titles, companies, query, filter text or ids, even from an invented tab", async () => {
    await request({ tab: "Zebrafinch-secret", q: "Gossamer", country: "Ghana", workType: "remote" });
    expect(timing()).toHaveLength(1);
    for (const [key, value] of Object.entries(timing()[0])) {
      if (key === "tab") expect(value).toBe("other");
      else expect(["number", "boolean"], key).toContain(typeof value);
    }
    const line = lines.find((l) => l.startsWith("[feed-timing] "))!;
    for (const secret of ["Zebrafinch", "Gossamer", "Ghana", "remote", "Umbrella", "Lagos", USER, "job-"]) expect(line).not.toContain(secret);
  });
});

describe("no line elsewhere", () => {
  it.each([["recent"], ["saved"]])("the %s tab", async (tab) => {
    await request({ tab });
    expect(timing()).toHaveLength(0);
  });

  it("a signed-out visitor", async () => {
    vi.mocked(getOptionalUser).mockResolvedValue(null as never);
    const tree = (await request({})) as unknown as Element;
    expect(tree.type).toBe(JobsPublicLanding);
    expect(timing()).toHaveLength(0);
  });
});

describe("a failing timer or logger changes nothing", () => {
  it("a logger that throws: the line was attempted, the page and the deferred work are unharmed", async () => {
    const plain = output(await request({}));
    let attempted = 0;
    vi.mocked(console.info).mockImplementation((...args: unknown[]) => {
      if (String(args[0]).startsWith("[feed-timing]")) attempted += 1;
      throw new Error("logger down");
    });
    expect(output(await request({}))).toEqual(plain);
    expect(attempted).toBe(1);
  });

  it("a clock that throws: the same page, and a line whose times are null", async () => {
    const plain = output(await request({}));
    lines = [];
    vi.spyOn(performance, "now").mockImplementation(() => {
      throw new Error("clock down");
    });
    expect(output(await request({}))).toEqual(plain);
    expect(timing()).toHaveLength(1);
    expect(timing()[0]).toMatchObject({ total_ms: null, window_fetch_ms: null, score_ms: null, rows_read: 2300 });
  });
});
