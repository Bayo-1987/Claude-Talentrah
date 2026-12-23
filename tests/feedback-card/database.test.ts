/**
 * FEEDBACK-WIDGET-1, real database: no client role can read or write the answers; the real action writes one row, is limited to 10 a day, and deleting the account removes the rows.
 * Needs a database with the migration applied.
 */
import { createClient as createSupabase } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, createAuthedTestUser, deleteTestUsers, type TestUser } from "../support/auth";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

type DB = SupabaseClient<Database>;

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/supabase/server")>()), createClient: async () => h.client }));
vi.mock("@/lib/flags/read", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/flags/read")>()), isFeatureEnabled: async () => true }));

import { submitFeedbackCardAction } from "@/lib/feedback-card/actions";

let user: TestUser & { client: DB };
const answer = { rating: 5, comment: "database test", route: "/jobs", device: "computer" as const };
const mine = async () => {
  const { data, error } = await admin.from("feedback_card_responses").select("rating, comment, route, role, plan, device_class").eq("user_id", user.id);
  if (error) throw new Error(error.message);
  return data;
};
const clear = async () => {
  const a = await admin.from("feedback_card_responses").delete().eq("user_id", user.id);
  if (a.error) throw new Error(a.error.message);
  const b = await admin.from("api_rate_limits").delete().eq("user_id", user.id).eq("bucket", "feedbackCard");
  if (b.error) throw new Error(b.error.message);
};

beforeAll(async () => {
  user = await createAuthedTestUser("feedback-card");
  h.client = user.client;
  await clear();
});
afterAll(async () => {
  await clear();
  await deleteTestUsers([user.id]);
});

describe("client roles", () => {
  const anon = () => createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const row = () => ({ user_id: user.id, rating: 1, route: "/jobs", role: "seeker", plan: "Free", device_class: "phone" });

  it.each(["signed-in", "signed-out"])("%s: cannot read, insert, change or delete", async (who) => {
    await admin.from("feedback_card_responses").insert(row());
    const db = who === "signed-in" ? user.client : (anon() as unknown as typeof user.client);
    const read = await db.from("feedback_card_responses").select("id").limit(1);
    const insert = await db.from("feedback_card_responses").insert(row());
    const update = await db.from("feedback_card_responses").update({ rating: 3 }).eq("user_id", user.id);
    const del = await db.from("feedback_card_responses").delete().eq("user_id", user.id);
    for (const r of [read, insert, update, del]) expect(r.error?.code).toBe("42501");
    expect(await mine()).toEqual([{ rating: 1, comment: null, route: "/jobs", role: "seeker", plan: "Free", device_class: "phone" }]);
    await clear();
  });
});

describe("the real action", () => {
  it("writes one row for the signed-in user with the server's role and plan", async () => {
    expect(await submitFeedbackCardAction(answer)).toEqual({ ok: true });
    expect(await mine()).toEqual([{ rating: 5, comment: "database test", route: "/jobs", role: "seeker", plan: "Free", device_class: "computer" }]);
    await clear();
  });

  it("allows 10 in a day and refuses the 11th", async () => {
    for (let i = 0; i < 10; i += 1) expect(await submitFeedbackCardAction(answer)).toEqual({ ok: true });
    expect(await submitFeedbackCardAction(answer)).toEqual({ ok: false, reason: "rate_limited" });
    expect(await mine()).toHaveLength(10);
    await clear();
  });
});

describe("account deletion", () => {
  it("removes the rows with the account", async () => {
    const gone = await admin.auth.admin.createUser({ email: `feedback-card-gone-${Date.now()}\u0040example.test`, email_confirm: true });
    const id = gone.data.user!.id;
    const ins = await admin.from("feedback_card_responses").insert({ user_id: id, rating: 2, route: "/jobs", role: "seeker", plan: "Free", device_class: "phone" });
    expect(ins.error).toBeNull();
    expect((await admin.auth.admin.deleteUser(id)).error).toBeNull();
    const left = await admin.from("feedback_card_responses").select("id").eq("user_id", id);
    expect(left.data).toEqual([]);
  });
});
