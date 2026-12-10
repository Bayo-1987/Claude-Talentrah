/**
 * PAYSTACK-CHANNELS-1 — the four checkout flows must not force Paystack channels.
 *
 * Each of the four real server actions runs, and so does the real `initializeTransaction`; only the edges are faked: the Supabase clients, the signed-in
 * user or employer, the router, and `fetch` (so the request body that would reach Paystack is captured). A `channels` array in that body overrides the
 * channels switched on in the Paystack dashboard, so for each flow the body must carry no `channels` key at all. The other fields are asserted too, so
 * the test is about the real body and not merely about the absence of one key.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ requests: [] as Array<{ url: string; body: Record<string, unknown> }> }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "www.example.test", "x-forwarded-proto": "https" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/analytics/posthog")>()), captureEvent: vi.fn() }));
vi.mock("@/lib/billing/renewals", () => ({ cancelPassAutoRenewal: vi.fn() }));
vi.mock("@/lib/mentorship/open-payment", () => ({ findOpenSessionPayment: async () => ({ kind: "none" }) }));
vi.mock("@/lib/auth/require-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/require-user")>()),
  requireUser: async () => ({ user: { id: "user-1", email: "buyer@example.test" } }),
}));
vi.mock("@/lib/employer/membership", () => ({
  requireEmployer: async () => ({ userId: "user-1", userEmail: "owner@example.test", emailConfirmed: true, role: "owner", organization: { id: "org-1", name: "Acme" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1", email: "buyer@example.test" } } }) },
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.single = async () => ({ data: { id: "pack-1", price_ngn: 2500 }, error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    rpc: async (name: string) => {
      if (name === "book_mentor_session") return { data: [{ session_id: "session-1", price_ngn: 5000 }], error: null };
      if (name === "talent_directory_listed_count") return { data: 50, error: null };
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
    from: (table: string) => {
      let inserted = false;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.or = () => q;
      q.limit = () => q;
      q.update = () => q;
      q.insert = () => {
        inserted = true;
        return q;
      };
      q.maybeSingle = async () => {
        if (table === "talent_directory_plans") return { data: { id: "plan-1", price_ngn: 200000, duration_days: 30 }, error: null };
        if (table === "talent_directory_subscriptions" && inserted) return { data: { id: "sub-1" }, error: null };
        return { data: null, error: null };
      };
      q.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: null });
      return q;
    },
  }),
}));

const testKey = `sk_test_${randomUUID()}`;
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  h.requests.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
  return { status: 200, ok: true, json: async () => ({ status: true, data: { authorization_url: "https://checkout.paystack.test/abc", access_code: "ac_1", reference: "ref_1" } }) } as unknown as Response;
});

beforeEach(() => {
  process.env.PAYSTACK_SECRET_KEY = testKey;
  h.requests = [];
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

import { initiatePurchaseAction } from "@/lib/billing/actions";
import { bookMentorSessionAction } from "@/lib/mentorship/actions";
import { topUpWalletAction } from "@/lib/employer/wallet-actions";
import { purchaseTalentDirectorySubscriptionAction } from "@/lib/talent-directory/subscription-actions";

/** The action redirects to Paystack's checkout page when it succeeds; anything else is a failure of the harness, not of the flow. */
async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    const m = (e as Error).message;
    if (m.startsWith("REDIRECT:")) return m.slice("REDIRECT:".length);
    throw e;
  }
  throw new Error("the action returned without redirecting");
}

function theInitializeBody(): Record<string, unknown> {
  const calls = h.requests.filter((r) => r.url === "https://api.paystack.co/transaction/initialize");
  expect(calls).toHaveLength(1);
  return calls[0].body;
}

const noChannelsKey = (body: Record<string, unknown>) => Object.prototype.hasOwnProperty.call(body, "channels");

describe("the real initialize request of each checkout flow carries no `channels` key", () => {
  it("Credits & Passes (/billing)", async () => {
    expect(await redirectedTo(() => initiatePurchaseAction("credit_pack", "pack-1"))).toBe("https://checkout.paystack.test/abc");
    const body = theInitializeBody();
    expect(noChannelsKey(body)).toBe(false);
    expect(body).toMatchObject({ email: "buyer@example.test", amount: 250000, currency: "NGN", callback_url: "https://www.example.test/billing/callback" });
    expect(String(body.reference)).toMatch(/^credit_pack_/);
  });

  it("Mentorship booking", async () => {
    expect(await redirectedTo(() => bookMentorSessionAction("slot-1", "mock_interview" as never))).toBe("https://checkout.paystack.test/abc");
    const body = theInitializeBody();
    expect(noChannelsKey(body)).toBe(false);
    expect(body).toMatchObject({ email: "buyer@example.test", amount: 500000, currency: "NGN", callback_url: "https://www.example.test/mentorship/book/callback" });
    expect(String(body.reference)).toMatch(/^mentor_session_/);
  });

  it("Employer ad-wallet top-up", async () => {
    const form = new FormData();
    form.set("amount", "5000");
    expect(await redirectedTo(() => topUpWalletAction(null, form))).toBe("https://checkout.paystack.test/abc");
    const body = theInitializeBody();
    expect(noChannelsKey(body)).toBe(false);
    expect(body).toMatchObject({ email: "owner@example.test", amount: 500000, currency: "NGN", callback_url: "https://www.example.test/employer/campaigns/topup-callback" });
    expect(String(body.reference)).toMatch(/^ad_wallet_topup_/);
  });

  it("Talent Directory subscription", async () => {
    expect(await redirectedTo(() => purchaseTalentDirectorySubscriptionAction("plan-1"))).toBe("https://checkout.paystack.test/abc");
    const body = theInitializeBody();
    expect(noChannelsKey(body)).toBe(false);
    expect(body).toMatchObject({ email: "owner@example.test", amount: 20000000, currency: "NGN", callback_url: "https://www.example.test/employer/talent-directory/callback" });
    expect(String(body.reference)).toMatch(/^talent_directory_subscription_/);
  });
});
