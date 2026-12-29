/**
 * closeStaleExternalPostings works in batches (INGEST-SWEEP-BATCH). One unbatched UPDATE over thousands of rows cannot finish inside the API's 8 s statement timeout,
 * and a cancelled statement rolls everything back, so the backlog never clears.
 *
 * Run against a FAKE table that evaluates the filters the code sends and, like the API, hands back at most 1,000 rows per request. The same behaviour against a real
 * database is in external-staleness-sweep-batch-db.test.ts; which rows qualify is also pinned by external-staleness-sweep.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeStaleExternalPostings } from "@/lib/jobs/expiry";
import { buildPlan } from "@/lib/jobs/sheet-import/plan";

const MAX_ROWS = 1000;
const NOW = new Date("2026-12-25T12:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - 72 * 3600_000).toISOString();
const MANUAL_EXEMPT = "external_source.is.null,external_source.not.like.manual-*";

interface Row {
  id: string;
  source_type: "external" | "internal";
  status: "open" | "closed";
  external_source: string | null;
  last_checked_at: string;
  expires_at: string | null;
  expires_at_source: string | null;
  closed_at: string | null;
}
type Filter = [op: string, column: string, value: unknown];
interface Statement {
  kind: "select" | "update";
  filters: Filter[];
  order: string | null;
  limit: number | null;
  values: Record<string, unknown> | null;
  head: boolean;
}
type Outcome = { data: { id: string }[] | null; error: { message: string } | null; count: number | null };

const db = vi.hoisted(() => ({
  rows: [] as unknown[],
  statements: [] as unknown[],
  /** Runs before a statement is applied; a returned string makes that statement fail with it. */
  before: null as null | ((s: unknown) => string | void),
  /** Runs after a statement is applied. */
  after: null as null | ((s: unknown) => void),
}));

function matches(row: Row, [op, column, value]: Filter): boolean {
  if (op === "or") {
    if (column !== MANUAL_EXEMPT) throw new Error(`unexpected or() filter: ${column}`);
    return row.external_source === null || !row.external_source.startsWith("manual-");
  }
  const actual = row[column as keyof Row];
  if (op === "eq") return actual === value;
  if (op === "lt") return actual !== null && String(actual) < String(value);
  if (op === "lte") return actual !== null && String(actual) <= String(value);
  if (op === "gt") return actual !== null && String(actual) > String(value);
  if (op === "in") return (value as unknown[]).includes(actual);
  if (op === "like") {
    if (value !== "manual-%") throw new Error(`unexpected like pattern: ${String(value)}`);
    return typeof actual === "string" && actual.startsWith("manual-");
  }
  throw new Error(`unexpected filter ${op}`);
}

function run(statement: Statement): Outcome {
  db.statements.push(statement);
  const failure = db.before?.(statement);
  if (failure) return { data: null, error: { message: failure }, count: null };
  const rows = db.rows as Row[];
  let hit = rows.filter((row) => statement.filters.every((f) => matches(row, f)));
  const count = hit.length;
  if (statement.order === "id") hit = [...hit].sort((a, b) => a.id.localeCompare(b.id));
  if (statement.limit !== null) hit = hit.slice(0, statement.limit);
  if (statement.kind === "update") for (const row of hit) Object.assign(row, statement.values);
  db.after?.(statement);
  return { data: statement.head ? null : hit.slice(0, MAX_ROWS).map((row) => ({ id: row.id })), error: null, count };
}

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    from: (table: string) => {
      if (table !== "job_postings") throw new Error(`unexpected table ${table}`);
      const statement: Statement = { kind: "select", filters: [], order: null, limit: null, values: null, head: false };
      const add = (op: string, column: string, value: unknown) => (statement.filters.push([op, column, value]), builder);
      const builder = {
        select: (_columns: string, options?: { head?: boolean }) => ((statement.head = !!options?.head), builder),
        update: (values: Record<string, unknown>) => ((statement.kind = "update"), (statement.values = values), builder),
        eq: (c: string, v: unknown) => add("eq", c, v),
        lt: (c: string, v: unknown) => add("lt", c, v),
        lte: (c: string, v: unknown) => add("lte", c, v),
        gt: (c: string, v: unknown) => add("gt", c, v),
        in: (c: string, v: unknown) => add("in", c, v),
        like: (c: string, v: unknown) => add("like", c, v),
        or: (expression: string) => add("or", expression, null),
        order: (column: string) => ((statement.order = column), builder),
        limit: (n: number) => ((statement.limit = n), builder),
        then: <T>(resolve: (value: Outcome) => T, reject?: (reason: unknown) => T) => Promise.resolve().then(() => run(statement)).then(resolve, reject),
      };
      return builder;
    },
  }),
}));

let serial = 0;
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
function add(count: number, over: Partial<Row>): Row[] {
  const made = Array.from({ length: count }, () => ({
    id: `00000000-0000-4000-8000-${String((serial += 1)).padStart(12, "0")}`,
    source_type: "external" as const,
    status: "open" as const,
    external_source: "greenhouse",
    last_checked_at: hoursAgo(1),
    expires_at: null,
    expires_at_source: null,
    closed_at: null,
    ...over,
  }));
  db.rows.push(...made);
  return made;
}
const stale = (n: number, over: Partial<Row> = {}) => add(n, { last_checked_at: hoursAgo(100), ...over });
const expiredManual = (n: number, over: Partial<Row> = {}) => add(n, { external_source: "manual-sheet-2026-11-02", expires_at: hoursAgo(2), expires_at_source: "stated", ...over });
const stillOpen = () => (db.rows as Row[]).filter((row) => row.status === "open");
const statements = () => db.statements as Statement[];
const updates = () => statements().filter((s) => s.kind === "update");
const isManual = (s: Statement) => s.filters.some(([op]) => op === "like");
const isStale = (s: Statement) => s.filters.some(([op, column]) => op === "lt" && column === "last_checked_at");
const without = (filters: Filter[]) => filters.filter(([op]) => op !== "in" && op !== "gt");
const STALE_PREDICATE: Filter[] = [["eq", "source_type", "external"], ["eq", "status", "open"], ["lt", "last_checked_at", CUTOFF], ["or", MANUAL_EXEMPT, null]];
// EXPIRED-AT-READ: the third update, any other external row past the date its source stated.
const PAST_PREDICATE: Filter[] = [["eq", "source_type", "external"], ["eq", "status", "open"], ["or", MANUAL_EXEMPT, null], ["lte", "expires_at", NOW.toISOString()]];
const MANUAL_PREDICATE: Filter[] = [["eq", "source_type", "external"], ["eq", "status", "open"], ["like", "external_source", "manual-%"], ["lt", "expires_at", NOW.toISOString()]];

afterEach(() => {
  db.rows.length = 0;
  db.statements.length = 0;
  db.before = null;
  db.after = null;
});

describe("batches of at most 200 ids", () => {
  it("closes every eligible row when there are more than the 1,000 one request returns, and counts them truthfully", async () => {
    stale(1150);
    expiredManual(1250);
    const swept = await closeStaleExternalPostings(NOW);
    expect(stillOpen()).toHaveLength(0);
    expect(swept.closed).toBe(2400);
    expect(new Set(swept.ids).size).toBe(2400);
    expect(updates()).toHaveLength(6 + 7);
    for (const u of updates()) {
      const ids = u.filters.find(([op]) => op === "in")?.[2] as string[] | undefined;
      expect(ids?.length, "every update names its ids").toBeGreaterThan(0);
      expect(ids!.length).toBeLessThanOrEqual(200);
    }
    for (const read of statements().filter((s) => s.kind === "select" && !s.head)) {
      expect(read.order).toBe("id");
      expect(read.limit).toBe(200);
    }
  });

  it("closes the 8,076 expired manual rows of the first run", async () => {
    expiredManual(8076);
    const swept = await closeStaleExternalPostings(NOW);
    expect(swept.closed).toBe(8076);
    expect(stillOpen()).toHaveLength(0);
    expect(updates()).toHaveLength(41);
  });

  it("repeats the whole original predicate on every batch of both updates, and writes only status and closed_at", async () => {
    stale(450);
    expiredManual(450);
    await closeStaleExternalPostings(NOW);
    const batches = updates();
    expect(batches).toHaveLength(6);
    for (const u of batches) {
      expect(without(u.filters)).toEqual(isManual(u) ? MANUAL_PREDICATE : STALE_PREDICATE /* no past-dated row here, so the third update never runs */);
      expect(u.values).toEqual({ status: "closed", closed_at: NOW.toISOString() });
    }
    for (const read of statements().filter((s) => s.kind === "select")) expect(without(read.filters)).toEqual(isManual(read) ? MANUAL_PREDICATE : isStale(read) ? STALE_PREDICATE : PAST_PREDICATE);
  });

  it("leaves the same rows alone as before", async () => {
    const closes = [
      ...expiredManual(1, { expires_at_source: "stated" }),
      ...expiredManual(1, { expires_at_source: "default" }),
      ...expiredManual(1, { expires_at_source: null }),
      ...stale(1, { external_source: null }),
      ...stale(1),
      // EXPIRED-AT-READ: re-confirmed an hour ago but past its source's date; it used to be left open.
      ...add(1, { expires_at: hoursAgo(5) }),
    ];
    const keeps = [
      ...expiredManual(1, { expires_at: hoursAgo(-48) }),
      ...expiredManual(1, { expires_at: null, last_checked_at: hoursAgo(1000) }),
      ...add(1, { expires_at: hoursAgo(-5) }),
      ...stale(1, { source_type: "internal" }),
      ...add(1, { last_checked_at: hoursAgo(71) }),
    ];
    const closedAlready = stale(1, { status: "closed", closed_at: hoursAgo(500) });
    const swept = await closeStaleExternalPostings(NOW);
    expect([...swept.ids].sort()).toEqual(closes.map((r) => r.id).sort());
    for (const row of keeps) expect(row.status).toBe("open");
    expect(closedAlready[0].closed_at).toBe(hoursAgo(500));
  });

  it("does not touch a row that changed between being read and being updated, and does not loop on it", async () => {
    const [extended, ...rest] = expiredManual(3);
    db.after = (s) => {
      const statement = s as Statement;
      if (statement.kind === "select" && isManual(statement) && !statement.head) extended.expires_at = hoursAgo(-72);
    };
    const swept = await closeStaleExternalPostings(NOW);
    expect(extended.status).toBe("open");
    expect(extended.closed_at).toBeNull();
    expect([...swept.ids].sort()).toEqual(rest.map((r) => r.id).sort());
    expect(swept.closed).toBe(2);
    expect(swept.failures).toBeUndefined();
  });

  it("with nothing eligible it reads once per rule and writes nothing", async () => {
    add(5, {});
    const swept = await closeStaleExternalPostings(NOW);
    expect(swept).toEqual({ closed: 0, ids: [] });
    expect(updates()).toHaveLength(0);
    expect(statements()).toHaveLength(3);
  });
});

describe("one update failing does not stop the other", () => {
  const timeout = "canceling statement due to statement timeout";

  it.each(["select", "update"] as const)("a failed %s in the first update still runs the second, and is reported", async (kind) => {
    stale(3);
    const manual = expiredManual(3);
    db.before = (s) => ((s as Statement).kind === kind && isStale(s as Statement) ? timeout : undefined);
    const swept = await closeStaleExternalPostings(NOW);
    expect(manual.every((row) => row.status === "closed")).toBe(true);
    expect(swept.closed).toBe(3);
    expect(swept.failures).toEqual([{ update: "stale-72h", closedBefore: 0, message: timeout }]);
  });

  it("a failed batch ends that update's loop and the count is what really closed", async () => {
    stale(3);
    expiredManual(1000);
    let manualUpdates = 0;
    db.before = (s) => {
      const statement = s as Statement;
      if (statement.kind === "update" && isManual(statement) && (manualUpdates += 1) === 3) return timeout;
    };
    const swept = await closeStaleExternalPostings(NOW);
    expect(manualUpdates, "no retry and no spinning after the failure").toBe(3);
    expect(swept.closed).toBe(403);
    expect((db.rows as Row[]).filter((row) => row.status === "closed")).toHaveLength(403);
    expect(swept.failures).toEqual([{ update: "manual-expired", closedBefore: 400, message: timeout }]);
  });

  it("a later run closes what a failure left", async () => {
    expiredManual(500);
    db.before = (s) => ((s as Statement).kind === "update" ? timeout : undefined);
    expect((await closeStaleExternalPostings(NOW)).closed).toBe(0);
    db.before = null;
    expect((await closeStaleExternalPostings(NOW)).closed).toBe(500);
    expect(stillOpen()).toHaveLength(0);
  });
});

describe("the time budget", () => {
  it("stops after the batch in flight, still gives each update one batch, says how many are left, and a second run finishes", async () => {
    stale(500);
    expiredManual(700);
    const first = await closeStaleExternalPostings(NOW, { shouldStop: () => true });
    expect(first.closed).toBe(400);
    expect(first.stoppedEarly).toBe(true);
    expect(first.remaining).toBe(300 + 500);
    const second = await closeStaleExternalPostings(NOW);
    expect(second.closed).toBe(800);
    expect(second.stoppedEarly).toBeUndefined();
    expect(second.remaining).toBeUndefined();
    expect(stillOpen()).toHaveLength(0);
  });

  it("is not reported as stopped early when the last batch happened to finish the work", async () => {
    expiredManual(150);
    const swept = await closeStaleExternalPostings(NOW, { shouldStop: () => true });
    expect(swept).toEqual({ closed: 150, ids: expect.any(Array) });
  });
});

describe("external rows past the date their source stated (EXPIRED-AT-READ)", () => {
  it("closes only past-dated rows, the exact instant included, in batches, and counts them apart", async () => {
    const past = [...add(450, { expires_at: hoursAgo(1) }), ...add(1, { expires_at: NOW.toISOString() }), ...add(1, { external_source: null, expires_at: hoursAgo(1) })];
    const keeps = [...add(1, { expires_at: hoursAgo(-1) }), ...add(1, { expires_at: null }), ...add(1, { source_type: "internal", expires_at: hoursAgo(1) })];
    stale(2);
    const swept = await closeStaleExternalPostings(NOW);
    expect(swept.closed).toBe(454);
    expect(swept.pastDateClosed).toBe(452);
    expect(past.every((row) => row.status === "closed" && row.closed_at === NOW.toISOString() && row.expires_at !== null)).toBe(true);
    expect(keeps.map((row) => row.status)).toEqual(["open", "open", "open"]);
    for (const u of updates().filter((s) => !isStale(s))) expect(without(u.filters)).toEqual(PAST_PREDICATE);
    expect(updates().filter((s) => !isStale(s))).toHaveLength(3);
  });

  it("shares the run's time budget: it takes one batch and says how many are left", async () => {
    add(500, { expires_at: hoursAgo(1) });
    const swept = await closeStaleExternalPostings(NOW, { shouldStop: () => true });
    expect(swept).toMatchObject({ closed: 200, pastDateClosed: 200, stoppedEarly: true, remaining: 300 });
  });
});

/* IMPORT-LIFETIME-7D: the importer's own date, given to the sweep. The sweep closes what is strictly past. */
describe("a sheet row with no stated deadline, at exactly 7 days", () => {
  const importedAt = new Date(NOW.getTime() - 7 * 24 * 3600_000);
  const columns = "id,origin,method,title,company,location,salary,date_posted,deadline,summary,description,requirements,qualifications,apply_email,apply_phone,apply_link,apply_text".split(",");
  const cells: Record<string, string> = { id: "1", origin: "recheck", method: "Link", title: "Role", company: "Company", location: "Lagos", summary: "A role.", apply_link: "https://careers.example.test/jobs/1", apply_text: "Apply at the link." };
  const csv = `${columns.join(",")}\r\n${columns.map((c) => cells[c] ?? "").join(",")}\r\n`;
  const plannedExpiry = () => buildPlan(csv, { now: importedAt }).items[0].insert.expires_at;

  it("stays open at 7 days to the millisecond, and closes one millisecond later", async () => {
    const [row] = expiredManual(1, { expires_at: plannedExpiry(), expires_at_source: "default" });
    expect((await closeStaleExternalPostings(NOW)).closed).toBe(0);
    expect(row.status).toBe("open");
    expect((await closeStaleExternalPostings(new Date(NOW.getTime() + 1))).closed).toBe(1);
    expect(row.status).toBe("closed");
  });
});
