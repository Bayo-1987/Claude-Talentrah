/**
 * MASS-EMAIL-QUOTA-FALLBACK-1. When the provider's response carries no daily and no monthly figure (production, 2 Dec 2026: only ratelimit-* headers), the runner used to refuse the
 * start with quota_headers_absent. It now estimates the room from the delivery ledger:
 *
 *   room = min(daily limit - claims24h - reserveDay, monthly limit - claimsMonth - reserveMonth)      (defaults 100 / 3,000 and a reserve of 50 / 1,000 for sign-in and other mail)
 *
 * The estimate is only used when quotaRoom(reading) is null; with any provider figure the run is exactly what it was and the ledger is not read. It fails closed (a ledger it cannot read, or
 * a room under 1, refuses the start before any claim). Fake provider, in-memory database and in-memory ledger only: no real email, no hosted call.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runEmailSend } from "@/lib/notifications/admin-messages/run-email";
import { deliveriesTable } from "@/lib/notifications/contract-db";
import type { EmailClaimLedger, QuotaFallbackDeps } from "@/lib/notifications/admin-messages/ports";
import { emailClaimLedgerFromClient } from "@/lib/notifications/admin-messages/supabase-ports";
import { resolveQuotaFallback, type QuotaFallbackSettings } from "@/lib/email/mass-send-config";
import { QUOTA_HEADERS, parseQuotaHeaders } from "@/lib/email/mass-send-provider";
import type { QuotaReading } from "@/lib/email/mass-send";
import { GOOD_QUOTA, makeWorld, uuid, type World } from "./mass-send-support";

const RATE_ONLY: QuotaReading = { rateRemaining: 9, dailyRemaining: null, monthlyRemaining: null };
const HOUR = 3_600_000;
const DEFAULTS = resolveQuotaFallback({});

/** An in-memory ledger over the fake database's own delivery rows, counted with the claim function's predicates. `reads` says how often it was asked. */
function memoryLedger(w: World) {
  const ledger = { reads: 0 } as EmailClaimLedger & { reads: number };
  ledger.emailClaimCounts = async (nowMs) => {
    ledger.reads += 1;
    const open = w.backend.deliveries.filter((d) => d.channel === "email" && d.kind === "admin_message" && d.released_at === null);
    const now = new Date(nowMs);
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    return {
      claims24h: open.filter((d) => nowMs - Date.parse(d.claimed_at) < 24 * HOUR).length,
      claimsMonth: open.filter((d) => Date.parse(d.claimed_at) >= monthStart).length,
    };
  };
  return ledger;
}

/** Puts n earlier mass-email claims (other people, another message) in the ledger, `hoursAgo` before the fake clock's now. */
function seedClaims(w: World, n: number, hoursAgo: number, sent = true) {
  const at = new Date(w.backend.now().getTime() - hoursAgo * HOUR).toISOString();
  for (let i = 0; i < n; i++) {
    w.backend.deliveries.push({ id: `seed-${hoursAgo}-${w.backend.deliveries.length}`, user_id: uuid(9000 + i), kind: "admin_message", subject_id: uuid(1), device_id: null, channel: "email", claimed_at: at, sent_at: sent ? at : null, released_at: null } as never);
  }
}

async function runWith(w: World, settings: Partial<QuotaFallbackSettings> | null = {}, ledger: EmailClaimLedger = memoryLedger(w)) {
  const message = await w.startedMessage();
  const quotaFallback: QuotaFallbackDeps | undefined = settings === null ? undefined : { ledger, settings: { ...DEFAULTS, ...settings } };
  const result = await runEmailSend({ ...w.deps, ...(quotaFallback ? { quotaFallback } : {}) }, message.id);
  return { result, message };
}
const sizes = (w: World) => w.fake.requests.map((r) => r.emails.length);
const emailClaims = (w: World) => w.backend.deliveries.filter((d) => d.channel === "email" && d.kind === "admin_message").length;

describe("with a provider figure the run is exactly what it was, and the ledger is not read", () => {
  it("both figures present: same result, same requests, with or without the fallback wired, and the ledger is never asked", async () => {
    const a = makeWorld({ people: 5, quota: GOOD_QUOTA });
    const b = makeWorld({ people: 5, quota: GOOD_QUOTA });
    const ledger = memoryLedger(b);
    const without = await runWith(a, null);
    const withIt = await runWith(b, {}, ledger);
    expect(withIt.result).toEqual(without.result);
    expect(sizes(b)).toEqual(sizes(a));
    expect(ledger.reads).toBe(0);
    expect(withIt.result.status).toBe("finished");
  });

  it("only a daily figure still decides the room (provider_quota_exhausted when it runs out), the ledger is not read", async () => {
    const w = makeWorld({ people: 5, quota: { rateRemaining: 9, dailyRemaining: 2, monthlyRemaining: null } });
    const ledger = memoryLedger(w);
    const { result } = await runWith(w, {}, ledger);
    expect(ledger.reads).toBe(0);
    expect(sizes(w)).toEqual([2]);
    expect(result.status).toBe("stopped_provider_quota");
    expect(result.reason).toBe("provider_quota_exhausted");
  });

  it("only a monthly figure still decides the room, the ledger is not read", async () => {
    const w = makeWorld({ people: 5, quota: { rateRemaining: 9, dailyRemaining: null, monthlyRemaining: 3 } });
    const ledger = memoryLedger(w);
    const { result } = await runWith(w, {}, ledger);
    expect(ledger.reads).toBe(0);
    expect(sizes(w)).toEqual([3]);
    expect(result.reason).toBe("provider_quota_exhausted");
  });

  it("a provider figure of 0 still refuses with provider_quota_exhausted, not with a fallback code", async () => {
    const w = makeWorld({ people: 3, quota: { rateRemaining: 9, dailyRemaining: 0, monthlyRemaining: 100 } });
    const { result } = await runWith(w);
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("provider_quota_exhausted");
  });
});

describe("with no daily and no monthly figure the room is estimated from the ledger", () => {
  it("rate-only reply (what production sends): the run goes ahead, every recipient is sent, and one counts-only line says how the room was found", async () => {
    const w = makeWorld({ people: 5, quota: RATE_ONLY });
    const ledger = memoryLedger(w);
    const { result } = await runWith(w, {}, ledger);
    expect(ledger.reads).toBe(1);
    expect(result.status).toBe("finished");
    expect(result.sent).toBe(5);
    const line = w.logs.find((l) => l.includes("fallback"))!;
    expect(line).toContain("claims24h=0");
    expect(line).toContain("claimsMonth=0");
    expect(line).toContain("room=50");
  });

  it("no reading at all (null) is the same case", async () => {
    const w = makeWorld({ people: 4, quota: null });
    const { result } = await runWith(w);
    expect(result.status).toBe("finished");
    expect(result.sent).toBe(4);
  });

  it("the reserve is taken off: 30 claims in the last 24 hours leave 100 - 30 - 50 = 20, so a 25-person message sends 20 and stops", async () => {
    const w = makeWorld({ people: 25, quota: RATE_ONLY });
    seedClaims(w, 30, 3);
    const { result, message } = await runWith(w);
    expect(sizes(w)).toEqual([20]);
    expect(result.sent).toBe(20);
    expect(result.status).toBe("stopped_provider_quota");
    expect(result.reason).toBe("quota_fallback_exhausted");
    expect(w.queuedCount(message.id)).toBe(5);
  });

  it("claims older than 24 hours do not count against the day (but do against the month)", async () => {
    const w = makeWorld({ people: 5, quota: RATE_ONLY });
    seedClaims(w, 60, 30);
    const { result } = await runWith(w);
    expect(w.logs.find((l) => l.includes("fallback"))).toContain("claims24h=0");
    expect(w.logs.find((l) => l.includes("fallback"))).toContain("claimsMonth=60");
    expect(result.sent).toBe(5);
  });

  it("released claims are not counted", async () => {
    const w = makeWorld({ people: 5, quota: RATE_ONLY });
    seedClaims(w, 40, 2);
    for (const d of w.backend.deliveries) d.released_at = new Date(w.backend.now().getTime()).toISOString();
    await runWith(w);
    expect(w.logs.find((l) => l.includes("fallback"))).toContain("claims24h=0");
  });

  it("the month side binds when it is smaller: 1,960 claims earlier in the month leave 3,000 - 1,960 - 1,000 = 40 against 50 for the day", async () => {
    const w = makeWorld({ people: 45, quota: RATE_ONLY, start: new Date("2026-10-26T12:00:00Z") });
    seedClaims(w, 1960, 72);
    const { result } = await runWith(w);
    expect(sizes(w)).toEqual([40]);
    expect(result.sent).toBe(40);
    expect(result.reason).toBe("quota_fallback_exhausted");
  });

  it("a cap raised to 80 still stops the room at 50: the estimate is tighter than the claim function's cap", async () => {
    const w = makeWorld({ people: 70, quota: RATE_ONLY, cap: 80 });
    const { result } = await runWith(w);
    expect(result.sent).toBe(50);
    expect(emailClaims(w)).toBe(50);
    expect(result.status).toBe("stopped_provider_quota");
    expect(result.reason).toBe("quota_fallback_exhausted");
    expect(result.remainingQueued).toBe(20);
  });
});

describe("the reserve", () => {
  it("defaults to 50 a day and 1,000 a month", () => {
    expect(DEFAULTS.reserveDay).toBe(50);
    expect(DEFAULTS.reserveMonth).toBe(1000);
    expect(DEFAULTS.dailyLimit).toBe(100);
    expect(DEFAULTS.monthlyLimit).toBe(3000);
  });

  it("comes from MASS_EMAIL_SIGNIN_RESERVE and MASS_EMAIL_SIGNIN_RESERVE_MONTH, and 0 is a real value", () => {
    expect(resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "10", MASS_EMAIL_SIGNIN_RESERVE_MONTH: "200" })).toMatchObject({ reserveDay: 10, reserveMonth: 200 });
    expect(resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "0" }).reserveDay).toBe(0);
  });

  it.each([undefined, "", "   ", "abc", "-5", "12.5", "1e3", "10 users", "0x10"])("an unset, non-numeric or negative value (%j) falls back to the default", (value) => {
    expect(resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: value, MASS_EMAIL_SIGNIN_RESERVE_MONTH: value })).toMatchObject({ reserveDay: 50, reserveMonth: 1000 });
  });

  it("the provider limits keep their existing env names and fall back to the defaults when invalid", () => {
    expect(resolveQuotaFallback({ MASS_EMAIL_PROVIDER_DAILY_LIMIT: "500", MASS_EMAIL_PROVIDER_MONTHLY_LIMIT: "20000" })).toMatchObject({ dailyLimit: 500, monthlyLimit: 20000 });
    expect(resolveQuotaFallback({ MASS_EMAIL_PROVIDER_DAILY_LIMIT: "0", MASS_EMAIL_PROVIDER_MONTHLY_LIMIT: "x" })).toMatchObject({ dailyLimit: 100, monthlyLimit: 3000 });
  });

  it("the provider limits the fallback uses are the ones the provider reading uses for the same env: invalid values give the same defaults, valid ones the same number", () => {
    for (const value of ["", "abc", "0", "-5", "2.5", "120"]) {
      const env = { MASS_EMAIL_PROVIDER_DAILY_LIMIT: value, MASS_EMAIL_PROVIDER_MONTHLY_LIMIT: value };
      // A reading with nothing used yet reports the whole limit as what is left, so the limit the provider reading applies can be read straight off it.
      const reading = parseQuotaHeaders({ [QUOTA_HEADERS.dailyUsed]: "0", [QUOTA_HEADERS.monthlyUsed]: "0" }, env)!;
      const settings = resolveQuotaFallback(env);
      expect(settings.dailyLimit, `daily limit for ${JSON.stringify(value)}`).toBe(reading.dailyRemaining);
      expect(settings.monthlyLimit, `monthly limit for ${JSON.stringify(value)}`).toBe(reading.monthlyRemaining);
    }
  });

  it("a smaller reserve gives more room: reserve 10 leaves 90, so the first request is 90 and the run stops there", async () => {
    const w = makeWorld({ people: 120, quota: RATE_ONLY });
    const { result } = await runWith(w, resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "10" }));
    expect(sizes(w)).toEqual([90]);
    expect(result.sent).toBe(90);
  });

  it("a reserve as large as the limit leaves no room and refuses the start", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const { result } = await runWith(w, resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "100" }));
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("quota_fallback_exhausted");
  });
});

describe("it fails closed", () => {
  it("room zero refuses the start with quota_fallback_exhausted: before any claim, no request, counts in the log", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    seedClaims(w, 50, 1);
    const before = emailClaims(w);
    const { result } = await runWith(w);
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("quota_fallback_exhausted");
    expect(emailClaims(w)).toBe(before);
    expect(w.fake.requests).toHaveLength(0);
    expect(w.logs.find((l) => l.includes("fallback"))).toContain("room=0");
    expect(w.logs.some((l) => l.includes("reason=quota_fallback_exhausted"))).toBe(true);
  });

  it("more claims than the room allows (a raised cap in the past) clamps to 0 and refuses, never a negative room", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    seedClaims(w, 90, 1);
    const { result } = await runWith(w);
    expect(result.reason).toBe("quota_fallback_exhausted");
    expect(w.logs.find((l) => l.includes("fallback"))).toContain("room=0");
  });

  it("a ledger read error refuses the start with quota_fallback_ledger_unreadable: no claim, no request, no outcome written", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const broken: EmailClaimLedger = { emailClaimCounts: async () => { throw new Error("connection refused zq7.leak@example.test"); } };
    const { result, message } = await runWith(w, {}, broken);
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("quota_fallback_ledger_unreadable");
    expect(emailClaims(w)).toBe(0);
    expect(w.fake.requests).toHaveLength(0);
    expect(w.queuedCount(message.id)).toBe(3);
  });

  it.each([
    ["NaN", Number.NaN],
    ["a negative count", -1],
    ["a fractional count", 2.5],
    ["a string", "7"],
    ["undefined", undefined],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("a non-numeric or impossible count (%s) is a ledger it cannot trust: refused with quota_fallback_ledger_unreadable", async (_name, bad) => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const ledger: EmailClaimLedger = { emailClaimCounts: async () => ({ claims24h: bad as never, claimsMonth: 0 }) };
    const { result } = await runWith(w, {}, ledger);
    expect(result.reason).toBe("quota_fallback_ledger_unreadable");
    expect(emailClaims(w)).toBe(0);
  });

  it("an answer with no counts at all is refused the same way", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const ledger: EmailClaimLedger = { emailClaimCounts: async () => undefined as never };
    const { result } = await runWith(w, {}, ledger);
    expect(result.reason).toBe("quota_fallback_ledger_unreadable");
  });
});

describe("batches and the room counter", () => {
  it("one batch never exceeds perRequest (100) or the room: 250 people with room 1,000 go 100, 100, 50", async () => {
    const w = makeWorld({ people: 250, quota: RATE_ONLY });
    const { result } = await runWith(w, { dailyLimit: 1050, monthlyLimit: 5000 });
    expect(sizes(w)).toEqual([100, 100, 50]);
    expect(Math.max(...sizes(w))).toBeLessThanOrEqual(100);
    expect(result.sent).toBe(250);
  });

  it("a room smaller than perRequest caps the first batch at the room: room 30 gives a request of 30", async () => {
    const w = makeWorld({ people: 120, quota: RATE_ONLY });
    await runWith(w, { dailyLimit: 80 });
    expect(sizes(w)).toEqual([30]);
  });

  it("the room goes down after each send, ALSO when the provider's reply is rate-only: perRequest 40, room 90 sends 40, 40, 10 and stops (a reply that reset the room would send 120)", async () => {
    const ok = { kind: "ok" as const, quota: RATE_ONLY };
    const w = makeWorld({ people: 130, quota: RATE_ONLY, config: { perRequest: 40 }, script: [ok, ok, ok, ok] });
    const { result } = await runWith(w, resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "10" }));
    expect(sizes(w)).toEqual([40, 40, 10]);
    expect(result.sent).toBe(90);
    expect(result.status).toBe("stopped_provider_quota");
    expect(result.reason).toBe("quota_fallback_exhausted");
    expect(result.remainingQueued).toBe(40);
  });

  it("the room goes down after each send when the provider's reply carries no quota at all", async () => {
    const w = makeWorld({ people: 130, quota: RATE_ONLY, config: { perRequest: 40 } });
    const { result } = await runWith(w, resolveQuotaFallback({ MASS_EMAIL_SIGNIN_RESERVE: "10" }));
    expect(sizes(w)).toEqual([40, 40, 10]);
    expect(result.sent).toBe(90);
  });

  it("a provider figure that arrives in a reply can only LOWER the room: a reply reporting 5 left makes the next batch 5", async () => {
    const w = makeWorld({ people: 60, quota: RATE_ONLY, config: { perRequest: 20 }, script: [{ kind: "ok", quota: { rateRemaining: 9, dailyRemaining: 5, monthlyRemaining: null } }] });
    await runWith(w);
    expect(sizes(w).slice(0, 2)).toEqual([20, 5]);
  });

  it("a provider figure that arrives in a reply never RAISES the room above the estimate", async () => {
    const w = makeWorld({ people: 120, quota: RATE_ONLY, script: [{ kind: "ok", quota: { rateRemaining: 9, dailyRemaining: 9999, monthlyRemaining: 9999 } }] });
    const { result } = await runWith(w);
    expect(result.sent).toBe(50);
  });
});

describe("the switch", () => {
  it.each(["off", "OFF", "Off", "  off  "])("MASS_EMAIL_QUOTA_FALLBACK=%j turns it off: quota_headers_absent, as before, and the ledger is not read", async (value) => {
    const settings = resolveQuotaFallback({ MASS_EMAIL_QUOTA_FALLBACK: value });
    expect(settings.enabled).toBe(false);
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const ledger = memoryLedger(w);
    const { result } = await runWith(w, settings, ledger);
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("quota_headers_absent");
    expect(ledger.reads).toBe(0);
    expect(emailClaims(w)).toBe(0);
  });

  it.each([undefined, "", "on", "ON", "no", "false", "0", "offf", "disabled"])("only the literal off turns it off: %j leaves it ON", (value) => {
    expect(resolveQuotaFallback({ MASS_EMAIL_QUOTA_FALLBACK: value }).enabled).toBe(true);
  });

  it("with no fallback wired at all (the dependency absent) absent headers refuse with quota_headers_absent, as on main", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    const { result } = await runWith(w, null);
    expect(result.status).toBe("refused_start");
    expect(result.reason).toBe("quota_headers_absent");
  });
});

describe("logs carry counts and codes only", () => {
  it("a run that uses the fallback writes no address and no token", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    await runWith(w);
    const text = w.logs.join("\n");
    expect(text).toContain("claims24h=");
    expect(text).not.toContain("zq7.");
    expect(text).not.toContain("example.test");
    expect(text).not.toContain("tok-");
  });

  it("a ledger error is logged as a code, never its message", async () => {
    const w = makeWorld({ people: 3, quota: RATE_ONLY });
    await runWith(w, {}, { emailClaimCounts: async () => { throw new Error("password=hunter2 zq7.leak@example.test"); } });
    const text = w.logs.join("\n");
    expect(text).toContain("reason=quota_fallback_ledger_unreadable");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("zq7.");
  });
});

describe("the real ledger reader counts with the claim function's predicates", () => {
  type Op = [string, ...unknown[]];
  function stubClient(counts: { day: number | null; month: number | null }, error: { message: string } | null = null) {
    const queries: Op[][] = [];
    const client = {
      from(table: string) {
        const ops: Op[] = [["from", table]];
        queries.push(ops);
        const builder: Record<string, unknown> = {};
        for (const name of ["select", "eq", "is", "gt", "gte"]) builder[name] = (...args: unknown[]) => (ops.push([name, ...args]), builder);
        builder.then = (resolve: (v: unknown) => void) => resolve({ count: ops.some((o) => o[0] === "gt") ? counts.day : counts.month, error });
        return builder;
      },
    };
    return { client: client as never, queries };
  }
  const NOW = Date.parse("2026-12-02T09:30:00Z");
  const ledgerTable: Op = (() => {
    const probe = stubClient({ day: 0, month: 0 });
    deliveriesTable(probe.client);
    return probe.queries[0][0];
  })();

  it("two head counts on the ledger: email, admin_message, not released; > now-24h and >= the first instant of the UTC month", async () => {
    const { client, queries } = stubClient({ day: 7, month: 41 });
    await expect(emailClaimLedgerFromClient(client).emailClaimCounts(NOW)).resolves.toEqual({ claims24h: 7, claimsMonth: 41 });
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(q[0]).toEqual(ledgerTable); // the very table the contract's own accessor reads (its name is not spelled in this file)
      expect(q).toContainEqual(["eq", "kind", "admin_message"]);
      expect(q).toContainEqual(["eq", "channel", "email"]);
      expect(q).toContainEqual(["is", "released_at", null]);
      expect(q.find((o) => o[0] === "select")![2]).toEqual({ count: "exact", head: true });
    }
    expect(queries[0]).toContainEqual(["gt", "claimed_at", "2026-12-01T09:30:00.000Z"]);
    expect(queries[1]).toContainEqual(["gte", "claimed_at", "2026-12-01T00:00:00.000Z"]);
  });

  it("an error, or a missing count, throws (the runner turns that into quota_fallback_ledger_unreadable) and never echoes the database's text", async () => {
    await expect(emailClaimLedgerFromClient(stubClient({ day: 1, month: 1 }, { message: "relation secret_table does not exist zq7.leak@example.test" }).client).emailClaimCounts(NOW)).rejects.toThrow(/could not count/);
    await expect(emailClaimLedgerFromClient(stubClient({ day: null, month: 3 }).client).emailClaimCounts(NOW)).rejects.toThrow(/could not count/);
    await expect(emailClaimLedgerFromClient(stubClient({ day: 1, month: null }).client).emailClaimCounts(NOW)).rejects.toThrow(/could not count/);
    await emailClaimLedgerFromClient(stubClient({ day: 1, month: 1 }, { message: "zq7.leak@example.test" }).client).emailClaimCounts(NOW).catch((e: Error) => expect(e.message).not.toContain("zq7."));
  });
});

describe("production wiring", () => {
  it("sendAdminMessageEmail hands the runner the real ledger reader and the settings read from the environment (a fallback that is not wired would change nothing)", () => {
    const wiring = readFileSync("src/lib/notifications/admin-messages/index.ts", "utf8");
    expect(wiring).toContain("quotaFallback: { ledger: emailClaimLedgerFromClient(client), settings: resolveQuotaFallback() }");
  });
});
