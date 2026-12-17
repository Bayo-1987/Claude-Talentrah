/**
 * RENEWAL-PENDING-AMOUNT-1, Talent Directory half: a subscription renewal whose charge outcome was unknown is settled at the amount of THAT charge, not at the plan's price today.
 * The Pass renewals had the same defect and the same fix (tests/billing/renewal-pending-amount.test.ts); this is its twin for the other recurring charge.
 *
 * The run that timed out wrote a pending payment row at the price of that day. If the plan's price changes before the next run verifies the charge, comparing with the price today read a
 * charge the organisation really paid as a mismatch, marked the payment failed and lapsed the subscription.
 *
 * Real database; only Paystack's client and Resend are mocked. The fixture plan is INACTIVE and uniquely named: nothing a buyer could see, and no other suite's plan row, is touched. The job selects every due
 * subscription account-wide, so the whole file holds the renewal-job lease.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { Database } from "@/lib/supabase/types";
import { createTestUser, deleteTestUsers } from "../support/auth";
import { acquireLock } from "../support/operators-lock";
import { deleteOrgsCascade } from "../support/delete-orgs";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
  if (!process.env[key]) throw new Error(`Talent Directory renewal test cannot run: ${key} is not set.`);
}
const admin: SupabaseClient<Database> = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

const charge = vi.hoisted(() => vi.fn());
const verify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/paystack/client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/paystack/client")>("@/lib/paystack/client");
  return { ...actual, chargeAuthorization: charge, verifyTransaction: verify };
});
vi.mock("@/lib/resend/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/resend/client")>()), getResendClient: () => null }));

const TAG = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const OLD_PRICE = 200_000;
const NEW_PRICE = 199_999;
let releaseLock: (() => Promise<void>) | undefined;
let userId = "";
let orgId = "";
let planId = "";
let subId = "NOT_SET";

beforeAll(async () => {
  releaseLock = await acquireLock(admin, "talent_directory_renewal_job_invariant", "renewal-pending-amount");
  userId = (await createTestUser("tdpamt")).id;
  const { data: org, error: orgError } = await admin.from("organizations").insert({ name: `TD Pending Amount ${TAG}`, created_by: userId, verified: true }).select("id").single();
  if (orgError || !org) throw new Error(`fixture organization: ${orgError?.message}`);
  orgId = org.id;
  const member = await admin.from("organization_members").insert({ organization_id: orgId, user_id: userId, role: "owner" });
  if (member.error) throw new Error(`fixture membership: ${member.error.message}`);
}, 300_000);

beforeEach(async () => {
  charge.mockReset();
  verify.mockReset();
  const plan = await admin.from("talent_directory_plans").insert({ name: `TDPA plan ${randomUUID().slice(0, 8)}`, duration_days: 30, price_ngn: OLD_PRICE, is_active: false }).select("id").single();
  if (plan.error || !plan.data) throw new Error(`fixture plan: ${plan.error?.message}`);
  planId = plan.data.id;
  const { data, error } = await admin
    .from("talent_directory_subscriptions")
    .insert({
      organization_id: orgId,
      plan_id: planId,
      status: "active",
      started_at: new Date(Date.now() - 31 * DAY).toISOString(),
      expires_at: new Date(Date.now() - DAY).toISOString(),
      authorization_code: "AUTH_tdpa_reusable",
      auto_renew_status: "active",
      next_renewal_date: new Date().toISOString().slice(0, 10),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`fixture subscription: ${error?.message}`);
  subId = data.id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (subId !== "NOT_SET") {
    const tx = await admin.from("payment_transactions").delete().eq("product_id", subId);
    if (tx.error) console.warn(`[cleanup] payment_transactions for ${subId}: ${tx.error.message}`);
    const sub = await admin.from("talent_directory_subscriptions").delete().eq("id", subId);
    if (sub.error) console.warn(`[cleanup] subscription ${subId}: ${sub.error.message}`);
    subId = "NOT_SET";
  }
  // The fixture plan lives for ONE test: other suites pick a plan with `.limit(1)` and no ordering.
  if (planId) {
    const { error } = await admin.from("talent_directory_plans").delete().eq("id", planId);
    if (error) console.warn(`[cleanup] plan ${planId}: ${error.message}`);
    planId = "";
  }
});

afterAll(async () => {
  try {
    await admin.from("payment_transactions").delete().eq("organization_id", orgId);
    await admin.from("talent_directory_subscriptions").delete().eq("organization_id", orgId);
    await deleteOrgsCascade(admin as never, [orgId]);
    if (userId) await deleteTestUsers([userId]);
  } finally {
    await releaseLock?.();
  }
}, 120_000);

const run = async () => (await import("@/lib/talent-directory/renewals")).runTalentDirectorySubscriptionRenewalJob();
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
const settledAt = (reference: string, amountNgn: number) => ({ status: "success", reference, amount: Math.round(amountNgn * 100), currency: "NGN", channel: "card" });
const editPrice = async (price: number) => {
  const { error } = await admin.from("talent_directory_plans").update({ price_ngn: price }).eq("id", planId);
  if (error) throw new Error(`price edit: ${error.message}`);
};
const subState = async () => (await admin.from("talent_directory_subscriptions").select("auto_renew_status, status, pending_renewal_reference, expires_at, renewal_attempt_count").eq("id", subId).single()).data!;
const txFor = async (reference: string) => (await admin.from("payment_transactions").select("amount, status").eq("paystack_reference", reference).single()).data;

/** Run 1, before any edit: Paystack times out, so a charge at the price of the day is of unknown outcome. Returns the reference the subscription keeps. */
async function runThatTimesOut(price: number): Promise<string> {
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  charge.mockRejectedValue(timeout);
  const summary = await run();
  expect(summary.indeterminate, "run 1 left one charge of unknown outcome").toBe(1);
  const { pending_renewal_reference: reference } = await subState();
  if (!reference) throw new Error("run 1 kept no reference");
  expect(await txFor(reference), "run 1 recorded the charge at the price of the day").toMatchObject({ amount: price, status: "pending" });
  charge.mockReset();
  return reference;
}

describe("a Talent Directory renewal of unknown outcome is settled at the amount of THAT charge", () => {
  it("a stored reference that verifies as a success at the OLD price, after the plan price was edited, is extended and recorded at the old price", async () => {
    const before = await subState();
    const reference = await runThatTimesOut(OLD_PRICE);

    await editPrice(NEW_PRICE); // the edit lands while the first charge is still of unknown outcome
    verify.mockResolvedValue(settledAt(reference, OLD_PRICE)); // Paystack: it went through, at what was charged
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.errors, `no reconciliation needed, got ${JSON.stringify(summary.errors.map((e) => e.message))}`).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(summary.lapsed).toBe(0);
    expect(await txFor(reference), "recorded at what was charged, now a success").toMatchObject({ amount: OLD_PRICE, status: "success" });
    const after = await subState();
    expect(after).toMatchObject({ auto_renew_status: "active", status: "active", pending_renewal_reference: null, renewal_attempt_count: 0 });
    expect(Date.parse(after.expires_at), "extended by one period from the old expiry").toBe(Date.parse(before.expires_at) + 30 * DAY);
    expect(charge, "and nothing is charged a second time").not.toHaveBeenCalled();
  });

  it("the guard still bites: Paystack settling the NEW price on a charge recorded at the old price is a mismatch, not an extension", async () => {
    const reference = await runThatTimesOut(OLD_PRICE);

    await editPrice(NEW_PRICE);
    verify.mockResolvedValue(settledAt(reference, NEW_PRICE)); // not what that transaction was charged
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect(summary.errors.map((e) => e.message).join("\n")).toMatch(/NEEDS RECONCILIATION: amount\/currency mismatch/);
    expect((await txFor(reference))?.status).toBe("failed");
    expect((await subState()).auto_renew_status).toBe("lapsed");
    expect(charge).not.toHaveBeenCalled();
  });

  it("a mismatch against the recorded amount is still a mismatch: one naira more than was charged does not extend", async () => {
    const reference = await runThatTimesOut(OLD_PRICE);

    verify.mockResolvedValue(settledAt(reference, OLD_PRICE + 1));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect(summary.errors.map((e) => e.message).join("\n")).toMatch(/NEEDS RECONCILIATION/);
    expect((await subState()).auto_renew_status).toBe("lapsed");
  });

  it("a stored reference with no payment row falls back to the plan's price today, as before", async () => {
    await editPrice(NEW_PRICE);
    const reference = `talent_directory_subscription_renewal_${randomUUID()}`;
    await admin.from("talent_directory_subscriptions").update({ pending_renewal_reference: reference, renewal_attempt_count: 1 }).eq("id", subId);
    verify.mockResolvedValue(settledAt(reference, NEW_PRICE));

    const summary = await run();

    expect(summary.errors).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(await txFor(reference), "no row existed, so one is written at the amount settled").toMatchObject({ amount: NEW_PRICE, status: "success" });
    expect((await subState()).pending_renewal_reference).toBeNull();
  });

  it("a stored reference with no payment row still rejects a settlement that is not today's price", async () => {
    await editPrice(NEW_PRICE);
    const reference = `talent_directory_subscription_renewal_${randomUUID()}`;
    await admin.from("talent_directory_subscriptions").update({ pending_renewal_reference: reference, renewal_attempt_count: 1 }).eq("id", subId);
    verify.mockResolvedValue(settledAt(reference, OLD_PRICE));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect((await subState()).auto_renew_status).toBe("lapsed");
  });
});

describe("an ordinary renewal still reads the CURRENT plan price", () => {
  it("a due subscription whose plan price was edited is charged the price on the plan today, and the payment row says so", async () => {
    await editPrice(NEW_PRICE);
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100), currency: "NGN", channel: "card" }));

    const summary = await run();

    expect(summary.errors).toEqual([]);
    expect(summary.renewed).toBe(1);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0][0].amountNgn, "today's price, not the price the subscription was bought at").toBe(NEW_PRICE);
    const { data: tx } = await admin.from("payment_transactions").select("amount, status").eq("product_id", subId).single();
    expect(tx).toMatchObject({ amount: NEW_PRICE, status: "success" });
  });

  it("a fresh charge settled at the wrong amount is still a mismatch against today's price (the fresh path was never the defect)", async () => {
    await editPrice(NEW_PRICE);
    charge.mockImplementation(async (a: { amountNgn: number; reference: string }) => ({ status: "success", reference: a.reference, amount: Math.round(a.amountNgn * 100) + 100, currency: "NGN", channel: "card" }));
    const log = quiet();
    const summary = await run();
    log.mockRestore();

    expect(summary.renewed).toBe(0);
    expect((await subState()).auto_renew_status).toBe("lapsed");
  });
});
