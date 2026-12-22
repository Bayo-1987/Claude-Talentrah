/**
 * A small in-memory stand-in for the Data API, for the match-score writers and the refresh (MATCH-SCORES-FLOOR-1 part 1b).
 *
 * It enforces the one thing the part-1 fakes did not: a select returns AT MOST `rowLimit` rows per request (the API's `max_rows`), whatever
 * range or limit the caller asked for. With `count: "exact"` it still reports how many rows matched. Every statement is recorded, and a
 * statement can be made to fail, throw, or never answer.
 */
export type Row = Record<string, unknown>;
export type Op = "select" | "upsert" | "delete" | "insert";

export interface Statement {
  op: Op;
  table: string;
  /** The filters as `[method, column]`, in call order. */
  filters: Array<[string, string]>;
  /** For a select: what was asked for. */
  columns?: string;
  countExact?: boolean;
  /** For a delete or upsert: how many ids or rows the statement carried. */
  size?: number;
}

export interface FakeOptions {
  tables: Record<string, Row[]>;
  /** The API's per-request row limit. */
  rowLimit?: number;
  /** `"<op> <table>"` answers with an error. */
  fail?: string[];
  /** `"<op> <table>"` rejects. */
  throws?: string[];
  /** `"<op> <table>"` never answers. */
  hang?: string[];
}

const KEYS: Record<string, string[]> = { match_scores: ["user_id", "job_posting_id"], match_score_coverage: ["user_id"] };

export function makeFakeMatchDb(opts: FakeOptions) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(opts.tables)) tables[name] = rows.slice();
  const rowLimit = opts.rowLimit ?? 1000;
  const statements: Statement[] = [];

  function from(table: string) {
    const rows = () => (tables[table] ??= []);
    const statement: Statement = { op: "select", table, filters: [] };
    const tests: Array<(r: Row) => boolean> = [];
    const orders: Array<[string, boolean]> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let single = false;
    let payload: Row[] = [];
    let ignoreDuplicates = false;
    let returning = false;

    const run = (): Promise<unknown> => {
      statements.push(statement);
      const key = `${statement.op} ${table}`;
      if (opts.hang?.includes(key)) return new Promise(() => {});
      if (opts.throws?.includes(key)) return Promise.reject(new Error(`simulated throw on ${key}`));
      if (opts.fail?.includes(key)) return Promise.resolve({ data: null, count: null, error: { message: `simulated failure on ${key}` } });

      const matching = rows().filter((r) => tests.every((t) => t(r)));
      if (statement.op === "delete") {
        const gone = new Set(matching);
        tables[table] = rows().filter((r) => !gone.has(r));
        return Promise.resolve({ data: null, count: matching.length, error: null });
      }
      if (statement.op === "insert") {
        rows().push(...payload);
        return Promise.resolve({ data: null, error: null });
      }
      if (statement.op === "upsert") {
        const keys = KEYS[table] ?? ["id"];
        const id = (r: Row) => keys.map((k) => String(r[k])).join("|");
        const index = new Map(rows().map((r, i) => [id(r), i]));
        const written: Row[] = [];
        for (const r of payload) {
          const at = index.get(id(r));
          if (at === undefined) {
            index.set(id(r), rows().push({ ...r }) - 1);
            written.push(r);
          } else if (!ignoreDuplicates) {
            rows()[at] = { ...rows()[at], ...r };
            written.push(r);
          }
        }
        return Promise.resolve({ data: returning ? written.slice(0, rowLimit) : null, error: null });
      }

      const sorted = matching.slice().sort((a, b) => {
        for (const [column, ascending] of orders) {
          const x = String(a[column] ?? "");
          const y = String(b[column] ?? "");
          if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1);
        }
        return 0;
      });
      const [lo, hi] = range ?? [0, Number.MAX_SAFE_INTEGER];
      const data = sorted.slice(lo, Math.min(hi + 1, lo + rowLimit, lo + (limit ?? Number.MAX_SAFE_INTEGER)));
      return Promise.resolve({ data: single ? (data[0] ?? null) : data, count: statement.countExact ? matching.length : null, error: null });
    };

    const filter = (method: string, column: string, test: (r: Row) => boolean) => {
      statement.filters.push([method, column]);
      tests.push(test);
      return builder;
    };
    const builder = {
      select(columns?: string, options?: { count?: string }) {
        if (statement.op === "upsert") returning = true;
        else {
          statement.columns = columns;
          statement.countExact = options?.count === "exact";
        }
        return builder;
      },
      upsert(batch: Row | Row[], options?: { ignoreDuplicates?: boolean }) {
        statement.op = "upsert";
        payload = Array.isArray(batch) ? batch : [batch];
        statement.size = payload.length;
        ignoreDuplicates = options?.ignoreDuplicates === true;
        return builder;
      },
      insert(batch: Row | Row[]) {
        statement.op = "insert";
        payload = Array.isArray(batch) ? batch : [batch];
        return builder;
      },
      delete() {
        statement.op = "delete";
        return builder;
      },
      eq: (c: string, v: unknown) => filter("eq", c, (r) => r[c] === v),
      in(c: string, list: unknown[]) {
        const set = new Set(list);
        statement.size = list.length;
        return filter("in", c, (r) => set.has(r[c]));
      },
      gte: (c: string, v: string) => filter("gte", c, (r) => String(r[c]) >= v),
      is: (c: string, v: unknown) => filter("is", c, (r) => (r[c] ?? null) === v),
      or: () => builder,
      order(c: string, o?: { ascending?: boolean }) {
        orders.push([c, o?.ascending !== false]);
        return builder;
      },
      range(a: number, b: number) {
        range = [a, b];
        return builder;
      },
      limit(n: number) {
        limit = n;
        return builder;
      },
      maybeSingle() {
        single = true;
        return builder;
      },
      then<A, B>(ok?: (value: unknown) => A, bad?: (reason: unknown) => B) {
        return run().then(ok, bad);
      },
    };
    return builder;
  }

  return {
    client: { from } as never,
    tables,
    statements,
    of: (op: Op, table: string) => statements.filter((s) => s.op === op && s.table === table),
  };
}
