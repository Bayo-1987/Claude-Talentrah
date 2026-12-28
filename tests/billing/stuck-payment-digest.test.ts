/**
 * STUCK-PAYMENT-ALERT-1, PR 1: the daily report of payments still `pending`. It READS and emails; it never asks Paystack, never fulfils and never writes.
 *
 * With D = today (UTC), the email LISTS every pending row created in [D-2 00:00Z, D-1 00:00Z), so each row is listed once, and only counts the older ones. Nothing in the list window: nothing is sent.
 * The fake database below enforces a server row cap, because PostgREST returns at most that many rows however many are asked for, and its write methods record any call.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import vercelConfig from "../../vercel.json";
import { fakeSecret } from "../support/fake-secret";

interface Row {
  id: string;
  paystack_reference: string | null;
  amount: number;
  currency: string;
  product_type: string;
  renewal_for_pass_id: string | null;
  created_at: string;
  status: string;
  [extra: string]: unknown;
}

const db = { rows: [] as Row[], cap: 1000, failOnPage: 0, pages: 0, selects: [] as string[], writes: [] as string[] };

/** Timestamps compare as microseconds, as Postgres compares them (a JS Date alone would round them off). */
const micros = (iso: string): number => Date.parse(iso) * 1000 + Number((/\.\d{3}(\d{3})/.exec(iso) ?? ["", "0"])[1]);

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let asked = Number.POSITIVE_INFINITY;
  const q = {
    select(columns: string) {
      db.selects.push(`${table}: ${columns}`);
      return q;
    },
    eq(column: string, value: string) {
      filters.push((r) => r[column] === value);
      return q;
    },
    lt(column: string, value: string) {
      filters.push((r) => micros(r[column] as string) < micros(value));
      return q;
    },
    gt(column: string, value: string) {
      filters.push((r) => (r[column] as string) > value);
      return q;
    },
    order(column: string) {
      if (column !== "id") throw new Error(`the fake only orders by id, not ${column}`);
      return q;
    },
    limit(n: number) {
      asked = n;
      return q;
    },
    insert: () => ((db.writes.push("insert"), q)),
    update: () => ((db.writes.push("update"), q)),
    upsert: () => ((db.writes.push("upsert"), q)),
    delete: () => ((db.writes.push("delete"), q)),
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      db.pages++;
      const answer =
        db.failOnPage === db.pages
          ? { data: null, error: { message: "relation secret_table is unreadable" } }
          : { data: db.rows.filter((r) => filters.every((f) => f(r))).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, Math.min(asked, db.cap)), error: null };
      return Promise.resolve(answer).then(resolve, reject);
    },
  };
  return q;
}

vi.mock("@/lib/supabase/service-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service-role")>()),
  createServiceRoleClient: () => ({ from: query, rpc: () => ((db.writes.push("rpc"), Promise.resolve({ data: null, error: null }))) }),
}));

const sent: Array<{ to: string; subject: string; text: string }> = [];
let refuse: string | null = null;
vi.mock("@/lib/resend/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend/client")>()),
  getResendClient: () => ({
    emails: {
      send: async (m: { to: string; subject: string; text: string }) => {
        if (refuse) return { error: { message: refuse } };
        sent.push(m);
        return { error: null };
      },
    },
  }),
}));

const { runStuckPaymentDigest } = await import("@/lib/billing/stuck-payment-digest");
const { sendAdminAlert } = await import("@/lib/admin/alert-email");
const route = await import("@/app/api/admin/send-stuck-payment-digest/route");

const NOW = new Date("2026-12-28T07:20:00.000Z"); // D = 28 Dec, so the list window is the whole of 26 Dec (UTC)
const START = "2026-12-26T00:00:00.000Z";
const END = "2026-12-27T00:00:00.000Z";
const CRON_VALUE = fakeSecret("token");
let n = 0;
function row(created_at: string, over: Partial<Row> = {}): Row {
  n++;
  const id = String(n).padStart(8, "0");
  return { id, paystack_reference: `example-ref-${id}`, amount: 2500, currency: "NGN", product_type: "credit_pack", renewal_for_pass_id: null, created_at, status: "pending", ...over };
}
const run = () => runStuckPaymentDigest({ now: NOW });
const email = () => {
  expect(sent, "exactly one email").toHaveLength(1);
  return sent[0];
};
const listedReferences = (text: string) => text.split("\n").map((l) => /^ {2}(\S+) {3}/.exec(l)?.[1]).filter((x): x is string => Boolean(x));

beforeEach(() => {
  db.rows = [];
  db.cap = 1000;
  db.failOnPage = 0;
  db.pages = 0;
  db.selects = [];
  db.writes = [];
  sent.length = 0;
  refuse = null;
  n = 0;
  vi.stubEnv("STUCK_PAYMENT_ALERT_EMAIL", "stuck-recipient");
  vi.stubEnv("ADMIN_ALERT_EMAIL", "admin-recipient");
  vi.stubEnv("CRON_SECRET", CRON_VALUE);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("which rows are listed", () => {
  it("takes the whole of D-2 to the millisecond: its first and last instants are in, the instant before is only counted, D-1 00:00 is neither", async () => {
    db.rows = [
      row("2026-12-25T23:59:59.999+00:00", { paystack_reference: "just-before" }),
      row("2026-12-25T23:59:59.999999+00:00", { paystack_reference: "a-microsecond-before" }),
      row(START, { paystack_reference: "first-instant" }),
      row("2026-12-26T23:59:59.999999+00:00", { paystack_reference: "last-instant" }),
      row(END, { paystack_reference: "next-day" }),
    ];
    const result = await run();
    expect(result).toMatchObject({ outcome: "sent", listed: 2, older: 2 });
    expect(listedReferences(email().text)).toEqual(["first-instant", "last-instant"]);
    for (const absent of ["just-before", "a-microsecond-before", "next-day"]) expect(email().text).not.toContain(absent);
  });

  it("uses the UTC day: any time on D gives the same window", async () => {
    db.rows = [row(START, { paystack_reference: "in-window" })];
    for (const now of ["2026-12-28T00:00:00.000Z", "2026-12-28T23:59:59.999Z"]) expect((await runStuckPaymentDigest({ now: new Date(now) })).listed, now).toBe(1);
    expect((await runStuckPaymentDigest({ now: new Date("2026-12-29T00:00:00.000Z") })).listed, "the next day it is older, not listed again").toBe(0);
  });

  it("lists every product, renewals included and marked, and only pending rows", async () => {
    db.rows = [
      row(START, { paystack_reference: "pack-checkout", product_type: "credit_pack" }),
      row(START, { paystack_reference: "pass-renewal", product_type: "pass", renewal_for_pass_id: "p1" }),
      row(START, { paystack_reference: "talent_directory_subscription_renewal_example", product_type: "talent_directory_subscription" }),
      row(START, { paystack_reference: "talent-checkout", product_type: "talent_directory_subscription" }),
      row(START, { paystack_reference: "wallet", product_type: "ad_wallet_topup" }),
      row(START, { paystack_reference: "session", product_type: "mentor_session" }),
      row(START, { paystack_reference: "already-paid", status: "success" }),
      row(START, { paystack_reference: "already-failed", status: "failed" }),
      row(START, { paystack_reference: "to-refund", status: "needs_refund" }),
    ];
    expect((await run()).listed).toBe(6);
    const line = (ref: string) => email().text.split("\n").find((l) => l.startsWith(`  ${ref}   `)) ?? "";
    expect(line("pack-checkout")).toMatch(/NGN 2,500 {3}55 h old {3}credit_pack {3}checkout$/);
    expect(line("pass-renewal")).toMatch(/pass {3}renewal$/);
    expect(line("talent_directory_subscription_renewal_example")).toMatch(/talent_directory_subscription {3}renewal$/);
    expect(line("talent-checkout")).toMatch(/talent_directory_subscription {3}checkout$/);
    expect(line("wallet")).toMatch(/ad_wallet_topup {3}checkout$/);
    expect(line("session")).toMatch(/mentor_session {3}checkout$/);
    for (const absent of ["already-paid", "already-failed", "to-refund"]) expect(email().text).not.toContain(absent);
  });

  it.each([1000, 500])("reads past the server's row cap (%i a page): every row is listed once and every older row counted", async (cap) => {
    db.cap = cap;
    db.rows = [...Array.from({ length: 2500 }, () => row(START)), ...Array.from({ length: 1200 }, () => row("2026-12-01T10:00:00.000Z", { amount: 100 }))];
    const result = await run();
    expect(result).toMatchObject({ listed: 2500, older: 1200 });
    const refs = listedReferences(email().text);
    expect(refs).toHaveLength(2500);
    expect(new Set(refs).size).toBe(2500);
    expect(email().text).toContain("NGN 120,000");
  });
});

describe("the footer and the wording", () => {
  it("counts the older rows, totals them per currency and gives the oldest age", async () => {
    db.rows = [row(START), row("2026-12-20T07:20:00.000Z", { amount: 2500 }), row("2026-11-18T07:20:00.000Z", { amount: 199999 }), row("2026-12-21T00:00:00.000Z", { amount: 10, currency: "USD" })];
    await run();
    expect(email().text).toContain("Older pending payments (created before 2026-12-26): 3, NGN 202,499 and USD 10; the oldest is 40 days old.");
    expect(email().subject).toBe("Stuck payments: 1 pending to check");
  });
  it("says there are none when there are none, and warns that pending may be an abandoned checkout", async () => {
    db.rows = [row(START)];
    await run();
    const text = email().text;
    expect(text).toContain("Older pending payments (created before 2026-12-26): none.");
    expect(text).toContain("Pending can mean an abandoned checkout, so check Paystack before acting.");
    expect(text).toContain("/admin/finance");
  });
});

describe("when nothing should be sent", () => {
  it("sends nothing when the list window is empty, even with older rows", async () => {
    db.rows = [row("2026-12-01T00:00:00.000Z"), row(END)];
    expect(await run()).toMatchObject({ outcome: "nothing_new", listed: 0, older: 1 });
    expect(sent).toHaveLength(0);
  });
  it("sends nothing at all with no pending rows", async () => {
    expect(await run()).toMatchObject({ outcome: "nothing_new", listed: 0, older: 0 });
    expect(sent).toHaveLength(0);
  });
});

describe("a failed read is an error, never 'nothing stuck'", () => {
  it.each([1, 2])("throws when page %i cannot be read, and sends nothing", async (page) => {
    db.cap = 1;
    db.failOnPage = page;
    db.rows = [row(START), row(START)];
    await expect(run()).rejects.toThrow(/could not read the pending payments/);
    expect(sent).toHaveLength(0);
  });
});

describe("who receives it", () => {
  const to = async () => {
    db.rows = [row(START)];
    await run();
    return email().to;
  };
  it("STUCK_PAYMENT_ALERT_EMAIL when set", async () => expect(await to()).toBe("stuck-recipient"));
  it.each(["", "   "])("ADMIN_ALERT_EMAIL when it is unset or blank (%j)", async (value) => {
    vi.stubEnv("STUCK_PAYMENT_ALERT_EMAIL", value);
    expect(await to()).toBe("admin-recipient");
  });
  it("neither: no throw, nothing sent, and says so", async () => {
    vi.stubEnv("STUCK_PAYMENT_ALERT_EMAIL", "");
    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    db.rows = [row(START)];
    expect(await run()).toMatchObject({ outcome: "no_recipient", listed: 1, older: 0 });
    expect(sent).toHaveLength(0);
  });
  it("every other alert still goes to ADMIN_ALERT_EMAIL", async () => {
    await sendAdminAlert({ subject: "s", text: "t" });
    expect(email().to).toBe("admin-recipient");
  });
});

describe("read only, and no personal data", () => {
  const PERSONAL = { user_id: "user-id-zz", organization_id: "org-id-zz", email: "person-field-zz", first_name: "Namefield", authorization_code: "auth-code-zz" };

  it("writes nothing and calls no database function", async () => {
    db.rows = [row(START), row("2026-12-01T00:00:00.000Z")];
    await run();
    expect(db.writes).toEqual([]);
  });

  it("reads only the columns it prints, never a user, organisation or card column", async () => {
    db.rows = [row(START)];
    await run();
    expect(db.selects.length).toBeGreaterThan(0);
    for (const s of db.selects) expect(s).toBe("payment_transactions: id, paystack_reference, amount, currency, product_type, renewal_for_pass_id, created_at");
  });

  it("puts none of it in the email or the log, and no reference in the log", async () => {
    const lines: string[] = [];
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    db.rows = [row(START, PERSONAL), row("2026-12-01T00:00:00.000Z", PERSONAL)];
    vi.useFakeTimers({ now: NOW });
    const res = await route.GET(new Request("http://t/api/admin/send-stuck-payment-digest", { headers: { authorization: `Bearer ${CRON_VALUE}` } }));
    const everything = `${email().subject}\n${email().text}\n${lines.join("\n")}\n${await res.text()}`;
    for (const value of Object.values(PERSONAL)) expect(everything).not.toContain(value);
    expect(lines.join("\n")).not.toContain("example-ref-");
  });

  it("imports nothing that can fulfil, reconcile or call Paystack, directly or through another file", () => {
    const root = path.resolve(__dirname, "../..");
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from\s+|import\(\s*|^import\s+)"((?:@\/|\.)[^"]+)"/gm)) {
        const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(path.dirname(file), spec);
        const found = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find(existsSync);
        if (found) walk(found);
      }
    };
    walk(path.join(root, "src/app/api/admin/send-stuck-payment-digest/route.ts"));
    const files = [...seen].map((f) => path.relative(root, f).split(path.sep).join("/"));
    expect(files).toContain("src/lib/billing/stuck-payment-digest.ts");
    expect(files.filter((f) => /lib\/billing\/(fulfill|reconcile)|lib\/paystack\//.test(f))).toEqual([]);
    expect(readFileSync(path.join(root, "src/lib/billing/stuck-payment-digest.ts"), "utf8")).not.toMatch(/\bfetch\(/);
  });
});

describe("the cron route", () => {
  const URL_ = "http://t/api/admin/send-stuck-payment-digest";
  const authed = () => new Request(URL_, { headers: { authorization: `Bearer ${CRON_VALUE}` } });
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    vi.useFakeTimers({ now: NOW });
    db.rows = [row(START)];
  });

  it("exports GET only", () => {
    expect(Object.keys(route).filter((k) => ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual(["GET"]);
  });
  it("refuses no credential, a wrong bearer and a wrong scheme, and reads nothing", async () => {
    for (const headers of [{}, { authorization: "Bearer not-the-secret" }, { authorization: CRON_VALUE }, { authorization: `Basic ${CRON_VALUE}` }, { "x-admin-secret": CRON_VALUE }] as Array<Record<string, string>>) {
      expect((await route.GET(new Request(URL_, { headers }))).status, JSON.stringify(headers)).toBe(401);
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await route.GET(new Request(URL_, { headers: { authorization: "Bearer " } }))).status).toBe(401);
    expect(db.pages).toBe(0);
    expect(sent).toHaveLength(0);
  });
  it("answers the counts and logs one line", async () => {
    const res = await route.GET(authed());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { outcome: "sent", listed: 1, older: 0 } });
    expect(lines).toEqual(["[stuck-payment-digest] listed=1 older=0 outcome=sent"]);
  });
  it("with no recipient: 200, one log line with counts only", async () => {
    vi.stubEnv("STUCK_PAYMENT_ALERT_EMAIL", "");
    vi.stubEnv("ADMIN_ALERT_EMAIL", "");
    const res = await route.GET(authed());
    expect(res.status).toBe(200);
    expect(lines).toEqual(["[stuck-payment-digest] listed=1 older=0 outcome=no_recipient"]);
  });
  it("answers 500 when the email could not be sent", async () => {
    refuse = "provider says no";
    const res = await route.GET(authed());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ result: { outcome: "send_failed", listed: 1, older: 0 } });
  });
  it("answers 500 when the rows cannot be read, without the database's text in the body", async () => {
    db.failOnPage = 1;
    const res = await route.GET(authed());
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret_table");
    expect(sent).toHaveLength(0);
  });
});

describe("the schedule", () => {
  it("runs once a day at 07:20 UTC", () => {
    expect(vercelConfig.crons.filter((c) => c.path === "/api/admin/send-stuck-payment-digest")).toEqual([{ path: "/api/admin/send-stuck-payment-digest", schedule: "20 7 * * *" }]);
  });
});
