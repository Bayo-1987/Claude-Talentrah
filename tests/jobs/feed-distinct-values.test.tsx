/**
 * FEED-LATENCY-1 phase 2, PR A: the "[feed-timing]" line carries distinct_values, the number of distinct titles, companies and location parts in the window.
 *
 * TEMPORARY with the line it tests: see src/lib/jobs/feed-timing.ts. Every name here is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const USER = "00000000-0000-4000-8000-000000000001";
/* 260 titles (more than the 200 that ship), 4 companies, and 3 location parts, one of them only ever inside a joined value. */
const BOARD = Array.from({ length: 520 }, (_, i) => ({
  id: `job-${String(i).padStart(4, "0")}`,
  posted_at: new Date("2026-12-19T00:00:00Z").toISOString(),
  title: `Role ${i % 260}`,
  company_name: `Company ${i % 4}`,
  location: i % 2 ? "Lagos; Accra" : "Lagos; Kano; Lagos",
  external_source: null,
  work_type: "onsite",
  seniority: null,
  jd_skills: ["sql"],
}));

function fakeClient() {
  const builder = (table: string) => {
    let range: [number, number] | null = null;
    let select = "";
    let single = false;
    const b: Record<string, unknown> = {};
    for (const m of ["eq", "neq", "gte", "lte", "gt", "lt", "or", "is", "not", "in", "order", "limit", "upsert", "insert", "update", "delete"]) b[m] = () => b;
    b.select = (s: string) => ((select = s ?? ""), b);
    b.range = (from: number, to: number) => ((range = [from, to]), b);
    b.maybeSingle = () => ((single = true), b);
    b.single = b.maybeSingle;
    b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      const window = table === "job_postings" && select.includes("jd_skills");
      const data = window ? BOARD.slice(range?.[0] ?? 0, (range?.[1] ?? BOARD.length) + 1) : single ? null : [];
      return Promise.resolve({ data, error: null, count: 0 }).then(ok, bad);
    };
    return b;
  };
  return { from: builder, rpc: () => Promise.resolve({ data: [], error: null }) };
}

let afterCallbacks: Array<() => unknown> = [];
let lines: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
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
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the feed-timing line", () => {
  it.each([["no search", {}], ["a search", { q: "role" }]])("%s: distinct_values is titles + companies + locations of the whole window", async (_name, params) => {
    await JobsPage({ searchParams: Promise.resolve(params) });
    for (const run of afterCallbacks.splice(0)) await run();
    const line = lines.find((l) => l.startsWith("[feed-timing] "))!;
    expect(JSON.parse(line.slice("[feed-timing] ".length)).distinct_values).toBe(260 + 4 + 3);
  });
});
