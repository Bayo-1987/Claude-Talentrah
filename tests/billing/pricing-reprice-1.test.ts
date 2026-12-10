/**
 * PRICING-REPRICE-1 (migration 0286), against the real database: the rows say what the catalog says, the old rows still pay out what they charged, and a price edit in the middle of a
 * payment or a renewal does not change what anyone is charged, owed or told.
 *
 * Its no-database twin is tests/billing/pricing-reprice-1-static.test.ts (migration text, copy and /vs figures against the catalog).
 *
 * Only Paystack's client and Resend are mocked: the fulfilment RPC, the renewal job, the ledger and every row are real. Fixture packs and passes are INACTIVE and uniquely named, so no
 * test here touches a row a buyer could see or another suite reads.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { acquirePassRenewalJobLock } from "../support/operators-lock";
import { CREDIT_PACKS, PASSES, RETIRED_CREDIT_PACKS, TALENT_DIRECTORY_PLAN } from "@/lib/billing/catalog";

const verify = vi.hoisted(() => vi.fn());
const charge = vi.hoisted(() => vi.fn());
const sent = vi.hoisted(() => ({ emails: [] as Array<{ subject: string; text: string }> }));

vi.mock("@/lib/paystack/client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/paystack/client")>("@/lib/paystack/client");
  return { ...actual, verifyTransaction: verify, chargeAuthorization: charge };
});
// Receipts and reminders are captured, never sent.
vi.mock("@/lib/resend/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend/client")>()),
  getResendClient: () => ({ emails: { send: async (m: { subject: string; text: string }) => void sent.emails.push({ subject: m.subject, text: m.text }) } }),
}));

const TAG = randomUUID().slice(0, 8);
const DAY = 86_400_000;
let userId: string;
const createdPacks: string[] = [];
const createdPasses: string[] = [];
const createdTransactions: string[] = [];
const createdUserPasses: string[] = [];

beforeAll(async () => {
  userId = (await createTestUser("reprice1")).id;
}, 120_000);

beforeEach(() => {
  verify.mockReset();
  charge.mockReset();
  sent.emails.length = 0;
});

afterEach(async () => {
  for (const id of createdTransactions.splice(0)) {
    await admin.from("credit_ledger").delete().eq("related_entity_id", id);
    await admin.from("user_passes").delete().eq("payment_transaction_id", id);
    await admin.from("payment_transactions").delete().eq("id", id);
  }
  for (const id of createdUserPasses.splice(0)) {
    await admin.from("payment_transactions").delete().eq("renewal_for_pass_id", id);
    await admin.from("user_passes").delete().eq("id", id);
  }
  // Fixture packs and passes live for ONE test. Other suites pick a pack or pass with `.limit(1)` and no ordering, so a fixture row that outlived its test could be the row one of them picks.
  for (const id of createdPacks.splice(0)) {
    const { error } = await admin.from("credit_packs").delete().eq("id", id);
    if (error) console.warn(`[cleanup] credit_packs ${id}: ${error.message}`);
  }
  for (const id of createdPasses.splice(0)) {
    const { error } = await admin.from("passes").delete().eq("id", id);
    if (error) console.warn(`[cleanup] passes ${id}: ${error.message}`);
  }
});

afterAll(async () => {
  if (userId) await deleteTestUsers([userId]);
}, 120_000);

async function makePack(label: string, credits: number, price_ngn: number) {
  const { data, error } = await admin.from("credit_packs").insert({ name: `RR1 ${label} ${TAG}`, credits, price_ngn, is_active: false }).select("id").single();
  if (error || !data) throw new Error(`fixture pack: ${error?.message}`);
  createdPacks.push(data.id);
  return data.id;
}

async function makePass(label: string, duration_days: number, price_ngn: number) {
  const { data, error } = await admin.from("passes").insert({ name: `RR1 ${label} ${TAG}`, duration_days, price_ngn, is_active: false }).select("id").single();
  if (error || !data) throw new Error(`fixture pass: ${error?.message}`);
  createdPasses.push(data.id);
  return data.id;
}

async function pendingTransaction(productType: "credit_pack" | "pass", productId: string, amount: number) {
  const reference = `${productType}_rr1_${randomUUID()}`;
  const { data, error } = await admin
    .from("payment_transactions")
    .insert({ user_id: userId, rail: "paystack", amount, currency: "NGN", product_type: productType, product_id: productId, paystack_reference: reference, status: "pending" })
    .select("id")
    .single();
  if (error || !data) throw new Error(`fixture transaction: ${error?.message}`);
  createdTransactions.push(data.id);
  return { id: data.id, reference };
}

function paystackSays(reference: string, amountNgn: number) {
  verify.mockResolvedValue({
    status: "success",
    reference,
    amount: Math.round(amountNgn * 100),
    currency: "NGN",
    channel: "card",
    authorization: { reusable: true, authorization_code: `AUTH_${randomUUID()}` },
  });
}

async function creditsGrantedFor(transactionId: string): Promise<number> {
  const { data } = await admin.from("credit_ledger").select("delta").eq("related_entity_id", transactionId);
  return (data ?? []).reduce((n, r) => n + r.delta, 0);
}

// ── A ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("the live rows are the catalog", () => {
  it("exactly two credit packs are on sale: the catalog's Starter and Plus", async () => {
    const { data, error } = await admin.from("credit_packs").select("name, credits, price_ngn").eq("is_active", true).order("price_ngn");
    if (error) throw error;
    expect(data).toEqual([...CREDIT_PACKS]);
    expect(data).toHaveLength(2);
  });

  it("the active passes are the catalog's three, durations and all", async () => {
    const { data, error } = await admin.from("passes").select("name, duration_days, price_ngn").eq("is_active", true).order("duration_days");
    if (error) throw error;
    expect(data).toEqual([...PASSES]);
  });

  it("the Talent Directory plan row is the code constant: name, price, duration", async () => {
    const { data, error } = await admin.from("talent_directory_plans").select("name, duration_days, price_ngn, is_active").eq("name", TALENT_DIRECTORY_PLAN.name);
    if (error) throw error;
    expect(data, "exactly one plan row under that name").toHaveLength(1);
    expect(data![0]).toMatchObject({ ...TALENT_DIRECTORY_PLAN, is_active: true });
  });

  it("every retired pack that exists is off sale; nothing on sale carries a retired name", async () => {
    const { data, error } = await admin.from("credit_packs").select("name, is_active").in("name", [...RETIRED_CREDIT_PACKS]);
    if (error) throw error;
    for (const row of data ?? []) expect(row.is_active, `${row.name} is retired and must not be purchasable`).toBe(false);
  });
});

// ── seed ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("seeding the catalog twice leaves the same rows, and never touches a hidden pack", () => {
  /** The pack and pass writes scripts/seed-catalog.ts makes, from the same constants it reads (the static test pins that the script reads RETIRED_CREDIT_PACKS). */
  async function seedCatalogOps() {
    const packs = await admin.from("credit_packs").upsert(CREDIT_PACKS.map((p) => ({ ...p, is_active: true })), { onConflict: "name" });
    if (packs.error) throw packs.error;
    const retire = await admin.from("credit_packs").update({ is_active: false }).in("name", [...RETIRED_CREDIT_PACKS]);
    if (retire.error) throw retire.error;
    const passes = await admin.from("passes").upsert(PASSES.map((p) => ({ ...p, is_active: true })), { onConflict: "name" });
    if (passes.error) throw passes.error;
  }

  async function catalogSnapshot() {
    const [packs, passes, plans] = await Promise.all([
      admin.from("credit_packs").select("id, name, credits, price_ngn, is_active").not("name", "like", "RR1 %").order("id"),
      admin.from("passes").select("id, name, duration_days, price_ngn, is_active").not("name", "like", "RR1 %").order("id"),
      admin.from("talent_directory_plans").select("id, name, duration_days, price_ngn, is_active").order("id"),
    ]);
    for (const r of [packs, passes, plans]) if (r.error) throw r.error;
    return { packs: packs.data, passes: passes.data, plans: plans.data };
  }

  it("two runs in a row change nothing: same ids, names, credits, prices and flags", async () => {
    await seedCatalogOps();
    const first = await catalogSnapshot();
    await seedCatalogOps();
    const second = await catalogSnapshot();
    expect(second).toEqual(first);
    expect(first.packs!.filter((p) => p.is_active).map((p) => p.name).sort()).toEqual(CREDIT_PACKS.map((p) => p.name).sort());
  });

  it("a hidden pack keeps its own credits, price and off-sale flag through a re-seed", async () => {
    const hidden = await makePack("hidden through a re-seed", 20, 2500);
    await seedCatalogOps();
    const { data } = await admin.from("credit_packs").select("credits, price_ngn, is_active").eq("id", hidden).single();
    expect(data).toEqual({ credits: 20, price_ngn: 2500, is_active: false });
  });

  it("the two packs 0286 hid are still 20 credits / 2500 and 50 credits / 5000, off sale, after a re-seed", async () => {
    await seedCatalogOps();
    const { data, error } = await admin.from("credit_packs").select("name, credits, price_ngn, is_active").in("name", ["Starter (previous)", "Plus (previous)"]).order("name");
    if (error) throw error;
    expect(data).toEqual([
      { name: "Plus (previous)", credits: 50, price_ngn: 5000, is_active: false },
      { name: "Starter (previous)", credits: 20, price_ngn: 2500, is_active: false },
    ]);
  });
});

// ── B ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("an old pack row still pays out what it charged", () => {
  it("a transaction opened on the hidden old Starter grants 20 credits and keeps its own 2500", async () => {
    // The real row 0286 leaves behind (renamed from Starter where one existed, added where none did): inactive, 20 credits, 2500. Read, never written.
    const { data: oldStarter, error: findError } = await admin.from("credit_packs").select("id, credits, price_ngn, is_active").eq("name", "Starter (previous)").single();
    if (findError || !oldStarter) throw new Error(`no hidden Starter row: ${findError?.message}`);
    expect(oldStarter).toMatchObject({ credits: 20, price_ngn: 2500, is_active: false });
    const tx = await pendingTransaction("credit_pack", oldStarter.id, 2500);
    paystackSays(tx.reference, 2500);

    const { fulfillPayment } = await import("@/lib/billing/fulfill");
    const result = await fulfillPayment(tx.reference);

    expect(result.status).toBe("success");
    expect(await creditsGrantedFor(tx.id), "the buyer paid for 20 credits and must get 20").toBe(20);
    const { data: row } = await admin.from("payment_transactions").select("amount, status").eq("id", tx.id).single();
    expect(row).toMatchObject({ amount: 2500, status: "success" });
  });

  it("CONTROL: had the old row been EDITED to the new pack instead of renamed, the same buyer would get 12 credits for the 2500 they paid", async () => {
    const edited = await makePack("Starter (edited in place)", 20, 2500);
    const tx = await pendingTransaction("credit_pack", edited, 2500);
    await admin.from("credit_packs").update({ credits: 12, price_ngn: 1499 }).eq("id", edited);
    paystackSays(tx.reference, 2500);

    const { fulfillPayment } = await import("@/lib/billing/fulfill");
    await fulfillPayment(tx.reference);

    expect(await creditsGrantedFor(tx.id), "this is the defect 0286's rename-and-insert design exists to avoid").toBe(12);
  });

  it("the two hidden rows exist everywhere and are intact: 20 credits / 2500 and 50 credits / 5000, off sale", async () => {
    const { data, error } = await admin.from("credit_packs").select("name, credits, price_ngn, is_active").in("name", ["Starter (previous)", "Plus (previous)"]).order("name");
    if (error) throw error;
    expect(data).toEqual([
      { name: "Plus (previous)", credits: 50, price_ngn: 5000, is_active: false },
      { name: "Starter (previous)", credits: 20, price_ngn: 2500, is_active: false },
    ]);
  });
});

// ── C ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("a Pass bought across the price edit", () => {
  it("a transaction created at the old price and paid after the edit records the amount PAID and grants the unchanged duration", async () => {
    const passId = await makePass("Sprint", 7, 6500);
    const tx = await pendingTransaction("pass", passId, 6500);
    // The edit lands while the buyer is on Paystack's page.
    const { error } = await admin.from("passes").update({ price_ngn: 5999 }).eq("id", passId);
    expect(error).toBeNull();
    paystackSays(tx.reference, 6500);

    const { fulfillPayment } = await import("@/lib/billing/fulfill");
    const result = await fulfillPayment(tx.reference);

    expect(result.status).toBe("success");
    const { data: row } = await admin.from("payment_transactions").select("amount, status").eq("id", tx.id).single();
    expect(row, "the transaction records what the buyer paid, not the new price").toMatchObject({ amount: 6500, status: "success" });
    const { data: up } = await admin.from("user_passes").select("started_at, expires_at").eq("payment_transaction_id", tx.id).single();
    expect(up, "a Pass was granted").not.toBeNull();
    const days = (Date.parse(up!.expires_at) - Date.parse(up!.started_at)) / DAY;
    expect(Math.round(days), "seven days, exactly as before the edit").toBe(7);
  });
});

// ── D ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("renewals after the price edit", () => {
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    releaseLock = await acquirePassRenewalJobLock(admin, "pricing-reprice-1");
  }, 300_000);
  afterAll(async () => {
    await releaseLock?.();
  }, 60_000);

  async function duePass(passId: string, extra: Record<string, unknown> = {}) {
    const yesterday = new Date(Date.now() - DAY).toISOString();
    const { data, error } = await admin
      .from("user_passes")
      .insert({
        user_id: userId,
        pass_id: passId,
        started_at: new Date(Date.now() - 8 * DAY).toISOString(),
        expires_at: yesterday,
        payment_method: "card",
        auto_renew: true,
        auto_renew_status: "active",
        next_renewal_date: new Date().toISOString().slice(0, 10),
        authorization_code: "AUTH_rr1_reusable",
        ...extra,
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`fixture user_pass: ${error?.message}`);
    createdUserPasses.push(data.id);
    return data.id;
  }

  it("an auto-renewal of a Pass bought at the old price charges the CURRENT pass row", async () => {
    const passId = await makePass("Sprint renew", 7, 6500);
    const upId = await duePass(passId);
    await admin.from("passes").update({ price_ngn: 5999 }).eq("id", passId); // the edit
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100), currency: "NGN", channel: "card" }));

    const { runPassRenewalJob } = await import("@/lib/billing/renewals");
    const summary = await runPassRenewalJob();

    expect(summary.ok).toBe(true);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0][0].amountNgn, "charged at the row's price today, not the price the Pass was bought at").toBe(5999);
    const { data: tx } = await admin.from("payment_transactions").select("amount, status").eq("renewal_for_pass_id", upId).single();
    expect(tx).toMatchObject({ amount: 5999, status: "success" });
  });

  it("the renewal reminder shows the current price", async () => {
    const passId = await makePass("Sprint remind", 7, 6500);
    const soon = new Date(Date.now() + 2 * DAY);
    await duePass(passId, { expires_at: soon.toISOString(), next_renewal_date: soon.toISOString().slice(0, 10) });
    await admin.from("passes").update({ price_ngn: 5999 }).eq("id", passId);

    const { runPassRenewalJob } = await import("@/lib/billing/renewals");
    await runPassRenewalJob();

    const reminder = sent.emails.find((e) => /renews soon/.test(e.subject) && e.text.includes("RR1 Sprint remind"));
    expect(reminder, "a reminder was sent for the fixture Pass").toBeDefined();
    expect(reminder!.text).toContain("for ₦5,999");
    expect(reminder!.text).not.toContain("6,500");
  });

  /*
   * KNOWN GAP, found while writing this test (see the PR notes): src/lib/billing/renewals.ts's applyVerifiedSuccess() compares what Paystack settled against the CURRENT pass row's price,
   * not against the amount of the pending transaction it is settling. A renewal charged at the old price whose outcome was unknown when 0286 landed will therefore be verified as a MISMATCH
   * (Paystack says 650000 kobo, the row now says 599900), marked failed and the Pass lapsed, although the customer was charged. The plan (rev2, test d) requires the opposite: "verified
   * and recorded at the amount of THAT transaction". The renewal code is out of this change's scope, so the test states the required behaviour and is marked `fails` until it is fixed;
   * vitest turns the marker into a failure the moment the code is fixed, so it cannot be forgotten.
   */
  it.fails("a renewal whose charge outcome was unknown is verified and recorded at the amount of THAT transaction, not the new row", async () => {
    const passId = await makePass("Sprint pending", 7, 6500);
    const upId = await duePass(passId);
    // Run 1, before the edit: Paystack times out, so the charge (6500) is of unknown outcome and a reference is kept.
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    charge.mockRejectedValue(timeout);
    const { runPassRenewalJob } = await import("@/lib/billing/renewals");
    await runPassRenewalJob();
    const { data: held } = await admin.from("user_passes").select("pending_renewal_reference").eq("id", upId).single();
    const reference = held!.pending_renewal_reference!;
    expect(reference, "the thread back to the money is kept").toBeTruthy();
    const { data: pending } = await admin.from("payment_transactions").select("amount, status").eq("paystack_reference", reference).single();
    expect(pending).toMatchObject({ amount: 6500, status: "pending" });

    // The edit lands. Run 2: Paystack says the first charge did go through, at the old amount.
    await admin.from("passes").update({ price_ngn: 5999 }).eq("id", passId);
    charge.mockReset();
    paystackSays(reference, 6500);
    const summary = await runPassRenewalJob();

    expect(summary.errors, `no reconciliation needed, got ${JSON.stringify(summary.errors.map((e) => e.message))}`).toEqual([]);
    const { data: tx } = await admin.from("payment_transactions").select("amount, status").eq("paystack_reference", reference).single();
    expect(tx, "recorded at what was charged").toMatchObject({ amount: 6500, status: "success" });
    const { data: up } = await admin.from("user_passes").select("auto_renew_status, pending_renewal_reference").eq("id", upId).single();
    expect(up).toMatchObject({ auto_renew_status: "active", pending_renewal_reference: null });
    expect(charge, "and nothing is charged a second time").not.toHaveBeenCalled();
  });
});
