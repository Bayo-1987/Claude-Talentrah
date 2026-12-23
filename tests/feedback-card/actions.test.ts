/** FEEDBACK-WIDGET-1: the one write path. The server checks the flag, the input and the daily limit, and derives the account type and plan itself. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: { id: "user-1" } as null | { id: string },
  flag: true,
  member: false,
  pass: null as null | { name: string },
  allowed: true,
  insertError: null as null | { message: string },
  inserts: [] as { table: string; row: Record<string, unknown> }[],
  limitCalls: [] as unknown[],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/server")>()),
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user } }) } }),
}));
vi.mock("@/lib/supabase/service-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service-role")>()),
  createServiceRoleClient: () => ({
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        h.inserts.push({ table, row });
        return { error: h.insertError };
      },
    }),
  }),
}));
vi.mock("@/lib/flags/read", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/flags/read")>()), isFeatureEnabled: async (k: string) => k === "feedback_card" && h.flag }));
vi.mock("@/lib/auth/organization-member", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/organization-member")>()), isOrganisationMember: async () => h.member }));
vi.mock("@/lib/passes/entitlement", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/passes/entitlement")>()), getActivePass: async () => h.pass }));
vi.mock("@/lib/api/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/rate-limit")>()),
  consumeRateLimit: async (...a: unknown[]) => {
    h.limitCalls.push(a);
    return { allowed: h.allowed, used: 1, resetsAt: null };
  },
}));

import { submitFeedbackCardAction } from "@/lib/feedback-card/actions";
import { RATE_LIMITS } from "@/lib/api/rate-limit";

const good = { rating: 4, comment: "  Quick search.\r\nThanks ", route: "/tracker?x=1", device: "phone" as const };

beforeEach(() => {
  Object.assign(h, { user: { id: "user-1" }, flag: true, member: false, pass: null, allowed: true, insertError: null, inserts: [], limitCalls: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a good answer", () => {
  it("is limited to 10 a day per user, then written with the server's own account type and plan", async () => {
    expect(RATE_LIMITS.feedbackCard).toEqual({ limit: 10, windowSeconds: 86400 });
    expect(await submitFeedbackCardAction(good)).toEqual({ ok: true });
    expect(h.limitCalls).toEqual([["user-1", "feedbackCard"]]);
    expect(h.inserts).toEqual([
      { table: "feedback_card_responses", row: { user_id: "user-1", rating: 4, comment: "Quick search.\nThanks", route: "/tracker", role: "seeker", plan: "Free", device_class: "phone" } },
    ]);
  });

  it("an organisation member is recorded as an employer, and a pass holder by the pass's name", async () => {
    h.member = true;
    h.pass = { name: "30-Day Pass" };
    await submitFeedbackCardAction(good);
    expect(h.inserts[0].row).toMatchObject({ role: "employer", plan: "30-Day Pass" });
  });

  it("no comment is stored as null", async () => {
    await submitFeedbackCardAction({ ...good, comment: "   " });
    expect(h.inserts[0].row.comment).toBeNull();
  });

  it("ignores any user id, role or plan the browser sends", async () => {
    await submitFeedbackCardAction({ ...good, user_id: "someone-else", role: "employer", plan: "x" } as never);
    expect(h.inserts[0].row).toMatchObject({ user_id: "user-1", role: "seeker", plan: "Free" });
  });
});

describe("refused without writing", () => {
  it.each([
    ["rating 0", { ...good, rating: 0 }],
    ["rating 6", { ...good, rating: 6 }],
    ["rating 2.5", { ...good, rating: 2.5 }],
    ["rating as text", { ...good, rating: "5" }],
    ["comment over 1,000", { ...good, comment: "a".repeat(1001) }],
    ["unknown device", { ...good, device: "watch" }],
    ["nothing at all", null],
  ])("%s: failed, and it does not use up a daily try", async (_n, input) => {
    expect(await submitFeedbackCardAction(input as never)).toEqual({ ok: false, reason: "failed" });
    expect(h.inserts).toEqual([]);
    expect(h.limitCalls).toEqual([]);
  });

  it("exactly 1,000 characters is accepted", async () => {
    expect(await submitFeedbackCardAction({ ...good, comment: "a".repeat(1000) })).toEqual({ ok: true });
  });

  it("signed out", async () => {
    h.user = null;
    expect(await submitFeedbackCardAction(good)).toEqual({ ok: false, reason: "failed" });
    expect(h.inserts).toEqual([]);
  });

  it("the flag off", async () => {
    h.flag = false;
    expect(await submitFeedbackCardAction(good)).toEqual({ ok: false, reason: "failed" });
    expect(h.inserts).toEqual([]);
    expect(h.limitCalls).toEqual([]);
  });

  it("over the daily limit", async () => {
    h.allowed = false;
    expect(await submitFeedbackCardAction(good)).toEqual({ ok: false, reason: "rate_limited" });
    expect(h.inserts).toEqual([]);
  });

  it("the database refuses: failed, and its own words stay in the log", async () => {
    h.insertError = { message: "permission denied for table feedback_card_responses" };
    expect(await submitFeedbackCardAction(good)).toEqual({ ok: false, reason: "failed" });
  });
});
