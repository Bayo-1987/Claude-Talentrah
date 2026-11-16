/**
 * The in-memory database answers every country audience exactly as the real one does. It shares its people and its expected answers with the test of the real database
 * (tests/supabase/migration-0280-audience-countries.test.ts) through tests/support/country-audience-cases.ts, so the two cannot drift apart.
 */
import { describe, expect, it } from "vitest";
import { MESSAGE_COUNTRY_ENTRIES } from "@/lib/admin/messages/countries";
import { FakeNotificationBackend } from "@/lib/notifications/fakes";
import { IN_AUDIENCE, LEGACY_CASES, LIST_CASES, REFUSED, ROWS } from "../support/country-audience-cases";

const ACTOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const idOf = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

function world() {
  const fake = new FakeNotificationBackend();
  fake.addAdmin(ACTOR, "op@example.test", ["user_messaging"]);
  for (const r of ROWS) fake.addPerson({ id: idOf(r.n), country: r.value, deletionRequested: r.excluded === "deleting", isQa: r.excluded === "qa" });
  return fake;
}
const resolve = async (fake: FakeNotificationBackend, params: object, key = "country") =>
  (await fake.resolveAdminSegment({ p_actor: ACTOR, p_key: key as never, p_params: params as never })).sort();
const set = (ns: readonly number[]) => ns.map(idOf).sort();

describe("the fake resolves a list of countries like the database", () => {
  it.each(LIST_CASES.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    expect(await resolve(world(), { countries: c.countries })).toEqual(set(c.expect));
  });
  it("all 252 entries reach exactly the people the Everyone audience reaches", async () => {
    const fake = world();
    const all = await resolve(fake, { countries: [...MESSAGE_COUNTRY_ENTRIES] });
    expect(all).toEqual(await resolve(fake, {}, "everyone"));
    expect(all).toEqual(set(IN_AUDIENCE));
  });
});

describe("the fake keeps the old single key exactly as it was", () => {
  it.each(LEGACY_CASES.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    expect(await resolve(world(), c.params)).toEqual(set(c.expect));
  });
});

describe("the fake refuses what the database refuses (22023)", () => {
  it.each(REFUSED.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    await expect(resolve(world(), c.params as object)).rejects.toMatchObject({ info: { code: "invalid_parameter" } });
  });
});
