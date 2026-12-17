/**
 * RENEWAL-PENDING-AMOUNT-1: a Pass renewal whose charge outcome was unknown is settled against the amount of THAT charge, not against whatever the Pass row costs today.
 *
 * Found while building the pricing change (PRICING-REPRICE-1): a renewal charged at the old price whose outcome was unknown when the price edit landed was verified against the NEW
 * price, read as a mismatch, marked failed and the Pass lapsed, although the customer had been charged. The recorded amount lives on the pending payment_transactions row that
 * the run which timed out wrote; both recovery paths (a stored reference that verifies as a success, and a reused reference that is refused and then verifies as a success) now read it.
 *
 * Real database; only Paystack's client and Resend are mocked. The fixture Pass is INACTIVE and uniquely named, so nothing a buyer could see, and no other suite's row, is touched.
 * Needs the Pass-renewal job lock, like every suite that runs the job.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { acquirePassRenewalJobLock } from "../support/operators-lock";

const verify = vi.hoisted(() => vi.fn());
const charge = vi.hoisted(() => vi.fn());

vi.mock("@/lib/paystack/client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/paystack/client")>("@/lib/paystack/client");
  return { ...actual, verifyTransaction: verify, chargeAuthorization: charge };
});
vi.mock("@/lib/resend/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/resend/client")>()), getResendClient: () => null }));

const TAG = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const OLD_PRICE = 6500;
const NEW_PRICE = 5999;
let userId: string;
let releaseLock: (() => Promise<void>) | undefined;
const createdPasses: string[] = [];
const createdUserPasses: string[] = [];

beforeAll(async () => {
  releaseLock = await acquirePassRenewalJobLock(admin, "renewal-pending-amount");
  userId = (await createTestUser("rpamt")).id;
}, 300_000);

beforeEach(() => {
  verify.mockReset();
  charge.mockReset();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of createdUserPasses.splice(0)) {
    const tx = await admin.from("payment_transactions").delete().eq("renewal_for_pass_id", id);
    if (tx.error) console.warn(`[cleanup] payment_transactions for ${id}: ${tx.error.message}`);
    const up = await admin.from("user_passes").delete().eq("id", id);
    if (up.error) console.warn(`[cleanup] user_passes ${id}: ${up.error.message}`);
  }
  // A fixture pass lives for ONE test: other suites pick a pass with `.limit(1)` and no ordering.
  for (const id of createdPasses.splice(0)) {
    const { error } = await admin.from("passes").delete().eq("id", id);
    if (error) console.warn(`[cleanup] passes ${id}: ${error.message}`);
  }
});

afterAll(async () => {
  if (userId) await deleteTestUsers([userId]);
  await releaseLock?.();
}, 120_000);

async function makePass(price_ngn: number, label = "renew") {
  const { data, error } = await admin.from("passes").insert({ name: `RPA ${label} ${TAG} ${randomUUID().slice(0, 6)}`, duration_days: 7, price_ngn, is_active: false }).select("id").single();
  if (error || !data) throw new Error(`fixture pass: ${error?.message}`);
  createdPasses.push(data.id);
  return data.id;
}

async function duePass(passId: string, extra: Record<string, unknown> = {}) {
  const { data, error } = await admin
    .from("user_passes")
    .insert({
      user_id: userId,
      pass_id: passId,
      started_at: new Date(Date.now() - 8 * DAY).toISOString(),
      expires_at: new Date(Date.now() - DAY).toISOString(),
      payment_method: "card",
      auto_renew: true,
      auto_renew_status: "active",
      next_renewal_date: new Date().toISOString().slice(0, 10),
      authorization_code: "AUTH_rpa_reusable",
      ...extra,
    })
    .select("id, expires_at")
    .single();
  if (error || !data) throw new Error(`fixture user_pass: ${error?.message}`);
  createdUserPasses.push(data.id);
  return data;
}

async function editPrice(passId: string, price: number) {
  const { error } = await admin.from("passes").update({ price_ngn: price }).eq("id", passId);
  if (error) throw new Error(`price edit: ${error.message}`);
}

const settledAt = (reference: string, amountNgn: number) => ({ status: "success", reference, amount: Math.round(amountNgn * 100), currency: "NGN", channel: "card" });
const run = async () => (await import("@/lib/billing/renewals")).runPassRenewalJob();
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

async function notFound() {
  const { PaystackDeclineError } = await import("@/lib/paystack/client");
  return new PaystackDeclineError("Transaction reference not found.", 400, { code: "transaction_not_found", type: "validation_error", bodyStatus: false });
}
async function duplicate() {
  const { PaystackDeclineError } = await import("@/lib/paystack/client");
  return new PaystackDeclineError("Duplicate Transaction Reference", 400, { code: "duplicate_reference", type: "validation_error", bodyStatus: false });
}

/** Run 1, before any edit: Paystack times out, so a charge at `price` is of unknown outcome. Returns the reference the Pass keeps. */
async function runThatTimesOut(upId: string, price: number): Promise<string> {
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  charge.mockRejectedValue(timeout);
  const log = quiet();
  await run();
  log.mockRestore();
  const { data: held } = await admin.from("user_passes").select("pending_renewal_reference").eq("id", upId).single();
  const reference = held?.pending_renewal_reference;
  if (!reference) throw new Error("run 1 kept no reference");
  const { data: pending } = await admin.from("payment_transactions").select("amount, status").eq("paystack_reference", reference).single();
  expect(pending, "run 1 recorded the charge at the price of the day").toMatchObject({ amount: price, status: "pending" });
  charge.mockReset();
  return reference;
}

const txFor = async (reference: string) => (await admin.from("payment_transactions").select("amount, status").eq("paystack_reference", reference).single()).data;
const passRowOf = async (upId: string) => (await admin.from("user_passes").select("auto_renew_status, pending_renewal_reference, expires_at, status").eq("id", upId).single()).data!;

describe("a renewal of unknown outcome is settled at the amount of THAT charge", () => {
  it("a stored reference that verifies as a success at the OLD price, after the price was edited, is extended and recorded at the old price", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE); // the edit lands while the first charge is still of unknown outcome
    verify.mockResolvedValue(settledAt(reference, OLD_PRICE)); // Paystack: it went through, at what was charged
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.errors, `no reconciliation needed, got ${JSON.stringify(summary.errors.map((e) => e.message))}`).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(await txFor(reference), "recorded at what was charged, now a success").toMatchObject({ amount: OLD_PRICE, status: "success" });
    const row = await passRowOf(up.id);
    expect(row).toMatchObject({ auto_renew_status: "active", pending_renewal_reference: null });
    expect(Date.parse(row.expires_at), "extended by one period from the old expiry").toBe(Date.parse(up.expires_at) + 7 * DAY);
    expect(charge, "and nothing is charged a second time").not.toHaveBeenCalled();
  });

  it("the guard still bites: Paystack settling the NEW price on a charge recorded at the old price is a mismatch, not an extension", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE);
    verify.mockResolvedValue(settledAt(reference, NEW_PRICE)); // not what that transaction was charged
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect(summary.errors.map((e) => e.message).join("\n")).toMatch(/NEEDS RECONCILIATION: amount\/currency mismatch/);
    expect((await txFor(reference))?.status).toBe("failed");
    expect((await passRowOf(up.id)).auto_renew_status).toBe("lapsed");
    expect(charge).not.toHaveBeenCalled();
  });

  it("a mismatch inside the recorded amount is still a mismatch: one naira more than was charged does not extend", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    verify.mockResolvedValue(settledAt(reference, OLD_PRICE + 1));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect(summary.errors.map((e) => e.message).join("\n")).toMatch(/NEEDS RECONCILIATION/);
    expect((await passRowOf(up.id)).auto_renew_status).toBe("lapsed");
  });

  it("a reused reference that is refused and then verifies as a success at the old price (the second recovery path) is extended at the old price", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE);
    // First look: Paystack says it never created the reference, so the same reference is asked again; Paystack refuses it as a duplicate; the second look finds the first charge, at the old price.
    verify.mockRejectedValueOnce(await notFound());
    charge.mockRejectedValueOnce(await duplicate());
    verify.mockResolvedValueOnce(settledAt(reference, OLD_PRICE));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.errors, `no reconciliation needed, got ${JSON.stringify(summary.errors.map((e) => e.message))}`).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(await txFor(reference)).toMatchObject({ amount: OLD_PRICE, status: "success" });
    expect(await passRowOf(up.id)).toMatchObject({ auto_renew_status: "active", pending_renewal_reference: null });
  });

  it("a reference Paystack never created is charged again at today's price, and the payment row records what was charged then", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE);
    verify.mockRejectedValueOnce(await notFound());
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100), currency: "NGN", channel: "card" }));
    const summary = await run();

    expect(summary.errors).toEqual([]);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0][0]).toMatchObject({ amountNgn: NEW_PRICE, reference });
    expect(await txFor(reference), "the row the timed-out run wrote said 6500; the card was charged 5999").toMatchObject({ amount: NEW_PRICE, status: "success" });
  });

  it("a reference Paystack never created, charged again at today's price and timing out AGAIN, is then settled at today's price (the row follows the new attempt)", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE);
    // Run 2: Paystack has never heard of the reference, so the SAME reference is charged again, now at 5999, and that attempt times out too.
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    verify.mockRejectedValueOnce(await notFound());
    charge.mockRejectedValueOnce(timeout);
    const log2 = quiet();
    await run();
    log2.mockRestore();
    expect(await txFor(reference), "the only charge that can exist is the one at 5999").toMatchObject({ amount: NEW_PRICE, status: "pending" });

    // Run 3: that attempt did go through, at 5999.
    verify.mockReset();
    verify.mockResolvedValue(settledAt(reference, NEW_PRICE));
    const summary = await run();

    expect(summary.errors, `no reconciliation needed, got ${JSON.stringify(summary.errors.map((e) => e.message))}`).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(await txFor(reference)).toMatchObject({ amount: NEW_PRICE, status: "success" });
    expect((await passRowOf(up.id)).auto_renew_status).toBe("active");
  });

  it("a duplicate-reference refusal that is still unfinished keeps the ORIGINAL amount: the charge that may exist is the old one", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    const reference = await runThatTimesOut(up.id, OLD_PRICE);

    await editPrice(passId, NEW_PRICE);
    verify.mockRejectedValueOnce(await notFound()); // first look: not created
    charge.mockRejectedValueOnce(await duplicate()); // refused: Paystack has it after all
    verify.mockResolvedValueOnce({ status: "pending", reference, amount: OLD_PRICE * 100, currency: "NGN", channel: "card" }); // second look: not finished
    const log = quiet();
    await run();
    log.mockRestore();
    expect(await txFor(reference), "still the old charge").toMatchObject({ amount: OLD_PRICE, status: "pending" });

    verify.mockReset();
    verify.mockResolvedValue(settledAt(reference, OLD_PRICE));
    const summary = await run();
    expect(summary.errors).toEqual([]);
    expect(await txFor(reference)).toMatchObject({ amount: OLD_PRICE, status: "success" });
  });

  it("a stored reference with no payment row falls back to today's price, as before", async () => {
    const passId = await makePass(NEW_PRICE);
    const reference = `pass_renewal_${randomUUID()}`;
    const up = await duePass(passId, { pending_renewal_reference: reference });
    verify.mockResolvedValue(settledAt(reference, NEW_PRICE));

    const summary = await run();

    expect(summary.errors).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(await txFor(reference)).toMatchObject({ amount: NEW_PRICE, status: "success" });
    expect((await passRowOf(up.id)).pending_renewal_reference).toBeNull();
  });
});

describe("an ordinary renewal still reads the CURRENT price", () => {
  it("a due Pass whose price was edited is charged the price on the row today, and the payment row says so", async () => {
    const passId = await makePass(OLD_PRICE);
    const up = await duePass(passId);
    await editPrice(passId, NEW_PRICE);
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100), currency: "NGN", channel: "card" }));

    const summary = await run();

    expect(summary.ok).toBe(true);
    expect(summary.renewed).toBe(1);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0][0].amountNgn, "today's price, not the price the Pass was bought at").toBe(NEW_PRICE);
    const { data: tx } = await admin.from("payment_transactions").select("amount, status").eq("renewal_for_pass_id", up.id).single();
    expect(tx).toMatchObject({ amount: NEW_PRICE, status: "success" });
  });

  it("a fresh charge settled at the wrong amount is still a mismatch against today's price (the fresh path was never the defect)", async () => {
    const passId = await makePass(NEW_PRICE);
    const up = await duePass(passId);
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100) + 100, currency: "NGN", channel: "card" }));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect((await passRowOf(up.id)).auto_renew_status).toBe("lapsed");
  });
});
