/**
 * PAYSTACK-CHANNELS-1 — what `initializeTransaction` actually puts on the wire.
 *
 * The real function runs; only `fetch` is faked, so the assertion is on the request body Paystack would receive, not on a mock of our own helper.
 * With no `channels` argument the body must carry no `channels` key at all: Paystack then offers whatever the account's own dashboard setting allows
 * (a `channels` array in the request overrides that setting, which is what the old fixed list did). The optional parameter itself stays, so a caller
 * that does pass a list still gets exactly that list.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeTransaction } from "@/lib/paystack/client";

const fetchMock = vi.fn();
// Generated at run time, not a literal: this repo's secret scan reads every committed assignment to a *_KEY / *_SECRET name.
const testKey = `sk_test_${randomUUID()}`;

beforeEach(() => {
  process.env.PAYSTACK_SECRET_KEY = testKey;
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => ({ status: true, data: { authorization_url: "https://checkout.paystack.test/abc", access_code: "ac_1", reference: "ref_1" } }),
  } as unknown as Response);
});
afterEach(() => vi.unstubAllGlobals());

const base = { email: "buyer@example.test", amountNgn: 2500, reference: "credit_pack_test_ref", callbackUrl: "https://www.example.test/billing/callback", metadata: { productType: "credit_pack" } };

function sentBody(): Record<string, unknown> {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("https://api.paystack.co/transaction/initialize");
  expect(init.method).toBe("POST");
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

describe("initializeTransaction request body", () => {
  it("with no channels argument, sends a body with no `channels` key", async () => {
    await initializeTransaction(base);
    const body = sentBody();
    expect(Object.prototype.hasOwnProperty.call(body, "channels")).toBe(false);
  });

  it("still sends everything else exactly as before: kobo amount, NGN, reference, callback, metadata", async () => {
    await initializeTransaction(base);
    expect(sentBody()).toEqual({
      email: "buyer@example.test",
      amount: 250000,
      currency: "NGN",
      reference: "credit_pack_test_ref",
      callback_url: "https://www.example.test/billing/callback",
      metadata: { productType: "credit_pack" },
    });
  });

  it("the optional parameter is kept: a caller that passes a list sends exactly that list", async () => {
    await initializeTransaction({ ...base, channels: ["bank_transfer"] });
    expect(sentBody().channels).toEqual(["bank_transfer"]);
  });
});
