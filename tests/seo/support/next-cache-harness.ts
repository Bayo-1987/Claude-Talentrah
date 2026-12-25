/**
 * Next's REAL `unstable_cache`, outside a server. Nothing here stands in for the cache itself: these are only the two things a running app gives it, an incremental
 * cache (here a Map) and a request store, so that stale-entry behaviour in a test is what a real request gets (served stale, refreshed behind it) and not an
 * assumption about it. Each `asRequest` call is one request: a new store, and the writes and background refreshes it started are awaited, as the server does.
 *
 * It reaches into Next's internals, which is the price of that. If a Next upgrade moves them, these tests fail loudly and this file is the one to change.
 *
 * The database is a stubbed `fetch` behind the real supabase-js anon client, so a "query" counted here is an HTTP request the app really made.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";

(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;

const entries = new Map<string, { value: unknown; lastModified: number }>();

class MapCacheHandler {
  async get(key: string) {
    return entries.get(key) ?? null;
  }
  async set(key: string, value: unknown) {
    entries.set(key, { value, lastModified: Date.now() });
  }
  async revalidateTag() {}
  resetRequestCache() {}
}

async function nextInternals() {
  const [{ IncrementalCache }, { workAsyncStorage }, { workUnitAsyncStorage }] = await Promise.all([
    import("next/dist/server/lib/incremental-cache"),
    import("next/dist/server/app-render/work-async-storage.external"),
    import("next/dist/server/app-render/work-unit-async-storage.external"),
  ]);
  const incrementalCache = new IncrementalCache({
    dev: false,
    minimalMode: false,
    requestHeaders: {},
    previewProps: { previewModeId: "test" },
    prerenderManifest: { version: 4, routes: {}, dynamicRoutes: {}, notFoundRoutes: [], preview: { previewModeId: "test" } },
    CurCacheHandler: MapCacheHandler,
  } as never);
  return { incrementalCache, workAsyncStorage, workUnitAsyncStorage };
}

export async function asRequest<T>(run: () => Promise<T>): Promise<T> {
  const { incrementalCache, workAsyncStorage, workUnitAsyncStorage } = await nextInternals();
  const work = { incrementalCache, route: "/test", nextFetchId: 1 } as { pendingRevalidates?: Record<string, Promise<unknown>> } & Record<string, unknown>;
  const unit = { type: "request", url: { pathname: "/test", search: "" } };
  try {
    return await workAsyncStorage.run(work as never, () => workUnitAsyncStorage.run(unit as never, run));
  } finally {
    await Promise.allSettled(Object.values(work.pendingRevalidates ?? {}));
  }
}

export const DB_URL = "http://db.test";
export const ANON_KEY = "anon-key-for-tests";

export interface Query {
  kind: "counts" | "preview";
  url: string;
  headers: Headers;
  body: string;
}

export const counts = (over: Record<string, number> = {}) => ({
  remote_count: 12, nigeria_count: 6, ghana_count: 0, kenya_count: 0, south_africa_count: 0, lagos_count: 9, abuja_count: 0, nairobi_count: 0, ...over,
});

export const previewRow = (title: string) => ({
  id: `00000000-0000-4000-8000-${title.length.toString().padStart(12, "0")}`,
  title, company_name: "Copper Lantern", location: "Lagos, Nigeria", work_type: "remote", source_type: "external", posted_at: "2026-12-20T08:00:00+00:00", import_feed_id: null,
});

/** What the database answers next. Change it between requests to stand for data that changed. */
export const db = {
  queries: [] as Query[],
  counts: counts(),
  rows: [previewRow("First listing")],
  total: 40,
  failing: false,
  reset() {
    this.queries = [];
    this.counts = counts();
    this.rows = [previewRow("First listing")];
    this.total = 40;
    this.failing = false;
    entries.clear();
  },
  of(kind: Query["kind"]) {
    return this.queries.filter((q) => q.kind === kind).length;
  },
};

export function installDatabase() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", DB_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const kind = url.includes("/rpc/job_landing_facet_counts") ? ("counts" as const) : ("preview" as const);
    if (kind === "preview" && !url.includes("/rest/v1/job_postings")) throw new Error(`unexpected request: ${url}`);
    db.queries.push({ kind, url, headers: new Headers(init?.headers), body: String(init?.body ?? "") });
    const answer = { failing: db.failing, counts: db.counts, rows: db.rows, total: db.total };
    // A real query takes time. Without this, two callers that should share one query could not overlap.
    await new Promise((r) => setTimeout(r, 5));
    if (answer.failing) {
      return new Response(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }), { status: 500, headers: { "content-type": "application/json" } });
    }
    if (kind === "counts") return new Response(JSON.stringify(answer.counts), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(answer.rows), {
      status: 200,
      headers: { "content-type": "application/json", "content-range": `0-${answer.rows.length - 1}/${answer.total}` },
    });
  });
}

export const START = new Date("2026-12-20T12:00:00Z").getTime();

/** The clock both the app and Next's cache read. Next measures an entry's age with `performance`, so it has to move with `Date`. */
export function installClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - performance.timeOrigin);
}

export const atSecond = (seconds: number) => vi.setSystemTime(START + seconds * 1000);
