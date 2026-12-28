/**
 * EXPIRED-AT-READ: confirming a queued Auto-Apply match is an apply too, and it spends credits. A job past its closing date is refused BEFORE the claim, so nothing is charged or submitted.
 * This is a check in the action; the same rule inside the database claim itself is a later migration. The action is the real one; the database and helpers are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ posting: null as null | Record<string, unknown>, rpcs: [] as string[] }));

function chain(table: string): Record<string, unknown> {
  // As the API does: only the joined columns that were selected come back.
  let joined: string[] = [];
  const result = () => {
    if (table !== "auto_apply_queue") return { data: { external_url: null }, error: null };
    return { data: { job_postings: h.posting && Object.fromEntries(joined.map((c) => [c, h.posting![c]])) }, error: null };
  };
  const c: Record<string, unknown> = new Proxy({}, {
    get: (_t, p) => {
      if (p === "then") return (res: (v: unknown) => unknown) => res(result());
      if (p === "maybeSingle" || p === "single") return async () => result();
      return (...args: unknown[]) => {
        const inner = p === "select" && typeof args[0] === "string" ? /job_postings\(([^)]*)\)/.exec(args[0]) : null;
        if (inner) joined = inner[1].split(",").map((s) => s.trim());
        return c;
      };
    },
  });
  return c;
}

vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/server")>()),
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) } }),
}));
vi.mock("@/lib/supabase/service-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service-role")>()),
  createServiceRoleClient: () => ({
    // The claim answers "no" so nothing after it runs: what is under test is whether it is reached at all.
    rpc: async (name: string) => (h.rpcs.push(name), { data: [{ ok: false, reason: "not_pending" }], error: null }),
    from: (table: string) => chain(table),
  }),
}));
vi.mock("@/lib/passes/entitlement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/passes/entitlement")>()),
  checkPassCoverage: async () => ({ covered: false, reason: "no_active_pass" }),
}));

import { confirmAutoApplyAction } from "@/lib/auto-apply/actions";

const PAST = new Date(Date.now() - 3_600_000).toISOString();
const AHEAD = new Date(Date.now() + 86_400_000).toISOString();
const job = (status: string, expires_at: string | null) => ({ status, expires_at, apply_email: null, apply_link_kind: null });

beforeEach(() => {
  h.rpcs = [];
});

describe("confirmAutoApplyAction", () => {
  it.each([["past its closing date", job("open", PAST)], ["closed", job("closed", null)]])("refuses a job that is %s, and claims nothing", async (_name, posting) => {
    h.posting = posting;
    expect(await confirmAutoApplyAction("queue-1")).toEqual({ ok: false, error: "That job has since closed, so it wasn't applied to." });
    expect(h.rpcs).toEqual([]);
  });

  it.each([["no closing date", job("open", null)], ["a closing date ahead", job("open", AHEAD)]])("with %s goes on to the claim", async (_name, posting) => {
    h.posting = posting;
    await confirmAutoApplyAction("queue-1");
    expect(h.rpcs).toEqual(["auto_apply_claim_submission"]);
  });

  it("with no readable job, leaves the answer to the claim, as before", async () => {
    h.posting = null;
    await confirmAutoApplyAction("queue-1");
    expect(h.rpcs).toEqual(["auto_apply_claim_submission"]);
  });
});
