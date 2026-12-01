/**
 * Diagnostics: when readQuota returns null it records WHY, in one log line, and the behaviour is otherwise unchanged (still null, so the runner still refuses).
 *
 * Four reasons: no_client, thrown_error, api_error, headers_missing. The line carries the reason, and for the two error cases only the error NAME and the HTTP status. It never
 * carries a key, an address, a header value or an error message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/resend/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/resend/client")>()), getResendClient: () => null }));

import { QUOTA_HEADERS, createResendMassProvider } from "@/lib/email/mass-send-provider";

const written: string[] = [];
const methods = ["log", "info", "warn", "error", "debug"] as const;

beforeEach(() => {
  written.length = 0;
  for (const m of methods) vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void written.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
});
afterEach(() => vi.restoreAllMocks());

const providerWith = (domainsList: () => Promise<unknown>) => createResendMassProvider(() => ({ domains: { list: domainsList } }) as never);
const quotaLines = () => written.filter((l) => l.includes("[mass-email] quota_unreadable"));

describe("readQuota records why it returned null", () => {
  it("no client: reason no_client", async () => {
    expect(await createResendMassProvider(() => null).readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("reason=no_client");
  });

  it("a thrown error: reason thrown_error, the error name only", async () => {
    class SocketHangUp extends Error {
      constructor() {
        super("socket hang up zq7.leak@example.test re_secretkey123");
        this.name = "SocketHangUp";
      }
    }
    const provider = providerWith(async () => {
      throw new SocketHangUp();
    });
    expect(await provider.readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("reason=thrown_error");
    expect(quotaLines()[0]).toContain("name=SocketHangUp");
    const text = written.join("\n");
    expect(text).not.toContain("zq7.");
    expect(text).not.toContain("re_secretkey123");
    expect(text).not.toContain("socket hang up");
  });

  it("an API error: reason api_error, the error name and status only", async () => {
    const provider = providerWith(async () => ({
      data: null,
      error: { name: "restricted_api_key", statusCode: 401, message: "This API key is restricted zq7.leak@example.test re_secretkey123" },
      headers: null,
    }));
    expect(await provider.readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("reason=api_error");
    expect(quotaLines()[0]).toContain("name=restricted_api_key");
    expect(quotaLines()[0]).toContain("status=401");
    const text = written.join("\n");
    expect(text).not.toContain("zq7.");
    expect(text).not.toContain("re_secretkey123");
    expect(text).not.toContain("restricted zq7");
  });

  it("headers missing: reason headers_missing, and no header value is written", async () => {
    const provider = providerWith(async () => ({ data: { data: [] }, error: null, headers: { "x-other": "very-private-value-42", [QUOTA_HEADERS.dailyUsed]: "many" } }));
    expect(await provider.readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("reason=headers_missing");
    expect(written.join("\n")).not.toContain("very-private-value-42");
  });

  it("headers missing: the log lists exactly the header NAMES that arrived (sorted, lower-case, no values) and the HTTP status", async () => {
    const provider = providerWith(async () => ({
      data: { data: [] },
      error: null,
      status: 200,
      headers: { "Content-Type": "application/json; secret-token-77", "X-Request-Id": "req-abc-999", "ratelimit-limit": "2", "retry-after": "5" },
    }));
    expect(await provider.readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("reason=headers_missing");
    expect(quotaLines()[0]).toContain("header_names=content-type,ratelimit-limit,retry-after,x-request-id");
    expect(quotaLines()[0]).toContain("status=200");
    const text = written.join("\n");
    for (const value of ["secret-token-77", "req-abc-999", "application/json"]) expect(text).not.toContain(value);
    expect(text).not.toContain(QUOTA_HEADERS.dailyUsed);
    expect(text).not.toContain(QUOTA_HEADERS.monthlyUsed);
  });

  it("headers missing with no headers at all and no status: says so, still one line", async () => {
    const provider = providerWith(async () => ({ data: { data: [] }, error: null, headers: null }));
    expect(await provider.readQuota()).toBeNull();
    expect(quotaLines()).toHaveLength(1);
    expect(quotaLines()[0]).toContain("header_names=none");
    expect(quotaLines()[0]).toContain("status=unknown");
  });

  it("a readable response logs nothing and still returns the reading", async () => {
    const provider = providerWith(async () => ({ data: { data: [] }, error: null, headers: { [QUOTA_HEADERS.dailyUsed]: "5" } }));
    expect(await provider.readQuota()).toEqual({ rateRemaining: null, dailyRemaining: 95, monthlyRemaining: null });
    expect(quotaLines()).toHaveLength(0);
  });

  it("an error response that still carries readable headers returns the reading, as before", async () => {
    const provider = providerWith(async () => ({ data: null, error: { name: "x", statusCode: 500 }, headers: { [QUOTA_HEADERS.dailyUsed]: "5" } }));
    expect(await provider.readQuota()).toEqual({ rateRemaining: null, dailyRemaining: 95, monthlyRemaining: null });
    expect(quotaLines()).toHaveLength(0);
  });
});
