/**
 * ADMIN-EMAIL-ROW-CAP-1: the email runner's queue read must not stop at the database's row cap (max_rows, 1000 per read).
 *
 * The real store (emailSendStoreFromClient) runs here over a table double that behaves like the database on the points that matter: it answers any read with at most CAP rows,
 * honours the order and the keyset filter, and counts exactly. The runner and the fake provider/ledger are the shared mass-send world, with only the queue read and the counts
 * handed to the real store, so what is proved is the real paging code, end to end, through the runner.
 */
import { describe, expect, it } from "vitest";
import { runEmailSend } from "@/lib/notifications/admin-messages/run-email";
import { emailSendStoreFromClient, QUEUE_PAGE_SIZE } from "@/lib/notifications/admin-messages/supabase-ports";
import type { NotificationClient } from "@/lib/notifications/contract-db";
import { APPROVER, CREATOR, makeWorld, uuid, type World } from "./mass-send-support";

type Row = { message_id: string; user_id: string; to_email: boolean; email_outcome: string | null };
type Filter = (r: Row) => boolean;

/** A query builder over rows, with the database's row cap and the calls it received. */
function tableDouble(rows: () => Row[], opts: { cap?: number; onRead?: (read: { after: string | null; limit: number | null }) => void } = {}) {
  const cap = opts.cap ?? QUEUE_PAGE_SIZE;
  return {
    from() {
      const filters: Filter[] = [];
      let head = false;
      let limit: number | null = null;
      let after: string | null = null;
      const builder = {
        select(_cols: string, o?: { head?: boolean }) {
          head = o?.head === true;
          return builder;
        },
        eq(col: keyof Row, v: unknown) {
          filters.push((r) => r[col] === v);
          return builder;
        },
        is(col: keyof Row, v: null) {
          filters.push((r) => r[col] === v);
          return builder;
        },
        not(col: keyof Row, _op: string, v: null) {
          filters.push((r) => r[col] !== v);
          return builder;
        },
        gt(col: keyof Row, v: string) {
          after = v;
          filters.push((r) => String(r[col]) > v);
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          limit = n;
          return builder;
        },
        then(resolve: (v: unknown) => void) {
          const matched = rows().filter((r) => filters.every((f) => f(r))).sort((a, b) => a.user_id.localeCompare(b.user_id));
          if (head) return resolve({ count: matched.length, data: null, error: null });
          opts.onRead?.({ after, limit });
          return resolve({ data: matched.slice(0, Math.min(cap, limit ?? cap)).map((r) => ({ user_id: r.user_id })), error: null });
        },
      };
      return builder;
    },
  } as unknown as NotificationClient;
}

/** The shared world, with the queue read and the counts coming from the real store over the world's own recipient rows. */
function worldWithRealStore(w: World, opts: { cap?: number; onRead?: (read: { after: string | null; limit: number | null }) => void } = {}) {
  const real = emailSendStoreFromClient(tableDouble(() => w.backend.recipients as unknown as Row[], opts));
  w.deps.store = { ...w.deps.store, queuedEmailRecipientIds: real.queuedEmailRecipientIds, emailRecipientCounts: real.emailRecipientCounts };
  return real;
}

/** The shared helper prepares with an audience limit of 500; this prepares at the 5000 ceiling, otherwise the same steps. */
async function startBig(w: World) {
  const row = w.backend.addDraftMessage({ createdBy: CREATOR, kind: "service_announcement", channels: ["email"], consentLine: null, title: "Platform notice", body: "Body." });
  await w.backend.prepareAdminMessage({ p_message: row.id, p_actor: CREATOR, p_max_audience: 5000 });
  await w.backend.submitAdminMessage({ p_message: row.id, p_actor: CREATOR });
  await w.backend.approveAdminMessage({ p_message: row.id, p_actor: APPROVER, p_kind_confirmed: "service_announcement" });
  await w.backend.startAdminMessageSend({ p_message: row.id, p_actor: CREATOR });
  return w.backend.messages.find((m) => m.id === row.id)!;
}

const RICH = { cap: 5000, ceiling: 10000 } as const;

describe("an audience over the row cap is emailed in full and finished once", () => {
  it("1500 recipients: all 1500 are sent, the message finishes once, nothing is left queued", async () => {
    const w = makeWorld({ people: 1500, ...RICH });
    const m = await startBig(w);
    worldWithRealStore(w);
    const result = await runEmailSend(w.deps, m.id);
    expect(result.status).toBe("finished");
    expect(result.sent).toBe(1500);
    expect(result.remainingQueued).toBe(0);
    expect(w.fake.requests.reduce((n, r) => n + r.emails.length, 0)).toBe(1500);
    expect(new Set(w.fake.requests.flatMap((r) => r.emails.map((e) => e.to))).size).toBe(1500);
    expect(w.backend.messages.find((x) => x.id === m.id)!.status).toBe("sent");
    expect(w.backend.messages.find((x) => x.id === m.id)!.sent_count).toBe(1500);
  });

  it("the database's own cap is what makes it wrong: the old single read of 1500 returns 1000 (control)", async () => {
    const w = makeWorld({ people: 1500, ...RICH });
    await startBig(w);
    const client = tableDouble(() => w.backend.recipients as unknown as Row[]) as unknown as { from(t: string): { select(c: string): { eq(c: string, v: unknown): { is(c: string, v: null): PromiseLike<{ data: unknown[] }> } } } };
    const one = await client.from("x").select("user_id").eq("to_email", true).is("email_outcome", null);
    expect(one.data.length).toBe(1000);
  });
});

describe("the paging itself", () => {
  const rowsOf = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ message_id: "m", user_id: uuid(i + 1), to_email: true, email_outcome: null }));

  it("pages of 1000 then 500: ids in order, none repeated, none skipped, the second read starts after the last id of the first", async () => {
    const reads: { after: string | null; limit: number | null }[] = [];
    const store = emailSendStoreFromClient(tableDouble(() => rowsOf(1500), { onRead: (r) => reads.push(r) }));
    const ids = await store.queuedEmailRecipientIds("m");
    expect(ids).toEqual(rowsOf(1500).map((r) => r.user_id));
    expect(reads).toEqual([{ after: null, limit: 1000 }, { after: uuid(1000), limit: 1000 }]);
  });

  it("exactly 1000 and exactly 2000 sit on the page boundary and neither loses or duplicates anyone", async () => {
    for (const n of [999, 1000, 1001, 2000, 2001]) {
      const reads: unknown[] = [];
      const ids = await emailSendStoreFromClient(tableDouble(() => rowsOf(n), { onRead: (r) => reads.push(r) })).queuedEmailRecipientIds("m");
      expect(ids.length, `n=${n}`).toBe(n);
      expect(new Set(ids).size, `n=${n}`).toBe(n);
      expect(reads.length, `n=${n}`).toBe(Math.floor(n / 1000) + 1); // a full page costs one more (empty or short) read
    }
  });

  it("rows that vanish between pages (a concurrent run settles them) do not make a later person get skipped", async () => {
    const rows = rowsOf(2500);
    let reads = 0;
    const store = emailSendStoreFromClient(
      tableDouble(() => rows, {
        onRead: () => {
          reads += 1;
          if (reads === 1) for (const r of rows.slice(0, 300)) r.email_outcome = "sent"; // after page 1 was served, the first 300 get an outcome
        },
      }),
    );
    const ids = await store.queuedEmailRecipientIds("m");
    // Page 1 was read before the change, so it still lists the first 1000; every later person is present once. Offset paging would have dropped 300 of them.
    expect(ids).toEqual(rows.slice(0, 1000).map((r) => r.user_id).concat(rows.slice(1000).map((r) => r.user_id)));
  });

  it("an empty queue is one read and no ids", async () => {
    const reads: unknown[] = [];
    expect(await emailSendStoreFromClient(tableDouble(() => [], { onRead: (r) => reads.push(r) })).queuedEmailRecipientIds("m")).toEqual([]);
    expect(reads.length).toBe(1);
  });
});

describe("the completeness guard", () => {
  it("a port that reads short (1000 of 1500, as the old one did) is refused at the finish: held, never finished, reason queue_incomplete", async () => {
    const w = makeWorld({ people: 1500, ...RICH });
    const m = await startBig(w);
    const real = worldWithRealStore(w);
    w.deps.store = { ...w.deps.store, queuedEmailRecipientIds: async (id) => (await real.queuedEmailRecipientIds(id)).slice(0, 1000) };
    const result = await runEmailSend(w.deps, m.id);
    expect(result.status).toBe("held_open_claims");
    expect(result.reason).toBe("queue_incomplete");
    expect(result.sent).toBe(1000);
    expect(w.backend.messages.find((x) => x.id === m.id)!.status).toBe("sending");
    expect(w.logs.some((l) => l.includes("queue_incomplete") && l.includes("expected=1500"))).toBe(true);
  });

  it("a resumed run with 300 of 500 already settled (200 queued) still finishes, once, with nothing refused", async () => {
    const w = makeWorld({ people: 500, ...RICH });
    const m = await w.startedMessage();
    worldWithRealStore(w);
    const mine = w.backend.recipients.filter((r) => r.message_id === m.id && r.to_email).sort((a, b) => a.user_id.localeCompare(b.user_id));
    for (const r of mine.slice(0, 300)) r.email_outcome = "sent";
    const result = await runEmailSend(w.deps, m.id);
    expect(result.status).toBe("finished");
    expect(result.reason).toBeNull();
    expect(result.sent).toBe(200);
    expect(w.fake.requests.reduce((n, r) => n + r.emails.length, 0)).toBe(200);
    expect(w.backend.messages.find((x) => x.id === m.id)!.status).toBe("sent");
    expect(w.logs.some((l) => l.includes("queue_incomplete"))).toBe(false);
  });

  it("under the cap nothing changes: 3 recipients finish exactly as before, and the guard sees 3 of 3", async () => {
    const w = makeWorld({ people: 3 });
    const m = await w.startedMessage();
    worldWithRealStore(w);
    const result = await runEmailSend(w.deps, m.id);
    expect([result.status, result.sent, result.remainingQueued]).toEqual(["finished", 3, 0]);
  });

  it("a store without the counts method (an older double) is not guarded and behaves as before", async () => {
    const w = makeWorld({ people: 3 });
    const m = await w.startedMessage();
    expect(w.deps.store.emailRecipientCounts).toBeUndefined();
    expect((await runEmailSend(w.deps, m.id)).status).toBe("finished");
  });
});
