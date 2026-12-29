/**
 * SITEMAP-CAP against a real database: the database itself leaves out short external descriptions (counted in characters), and the access rules leave out what a signed-out
 * visitor cannot open. Every row here is this file's own; other files' jobs may be in the sitemap too, and are ignored.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", async () => {
  const { createPublicReadClient } = await import("@/lib/supabase/public-read");
  return { createClient: async () => createPublicReadClient() };
});
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), unstable_cache: (read: unknown) => read }));

import sitemap from "@/app/sitemap";
import { admin, createTestUser, deleteTestUsers } from "../support/auth";
import { deleteTestOrgs } from "../support/cleanup";

for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const) if (!process.env[key]) throw new Error(`cannot run: ${key} is not set.`);

const RUN = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const LONG = "A role invented for a test. ".repeat(20);
const ids: Record<string, string> = {};
const postings: string[] = [];
const orgs: string[] = [];
const users: string[] = [];

const ok = <T,>(r: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
};

/** An id that starts with `first`, so a test can put two rows in different parts. */
const idIn = (first: string) => `${first}${randomUUID().slice(1)}`;

async function post(name: string, over: Record<string, unknown> = {}) {
  const row = ok(
    await admin
      .from("job_postings")
      .insert({
        source_type: "external", title: `Zq${RUN} ${name}`, company_name: `Zq ${RUN} Company`, location: "Lagos, Nigeria", description: LONG,
        external_url: `https://example.test/${randomUUID()}`, external_source: `sitemap-all-${RUN}`, status: "open", posted_at: at(-HOUR), last_checked_at: at(0),
        dedup_fingerprint: `sitemap-all-${randomUUID()}`, ...over,
      } as never)
      .select("id")
      .single(),
  ) as { id: string };
  ids[name] = row.id;
  postings.push(row.id);
}

beforeAll(async () => {
  const owner = await createTestUser("sitemap-all-owner", { first_name: "Zq", country: "Nigeria" });
  users.push(owner.id);
  for (const verified of [true, false]) {
    const org = ok(await admin.from("organizations").insert({ name: `Zq ${RUN} ${verified ? "Verified" : "Unverified"}`, verified, created_by: owner.id } as never).select("id").single()) as { id: string };
    orgs.push(org.id);
  }
  const [verified, unverified] = orgs;
  const employer = (organization_id: string) => ({ source_type: "internal", organization_id, external_url: null, external_source: null });

  await post("plain");
  await post("short499", { description: "d".repeat(499) });
  await post("long500", { description: "d".repeat(500) });
  await post("accents499", { description: "é".repeat(499) });
  await post("accents500", { description: "é".repeat(500) });
  await post("lines500", { description: "line\n".repeat(100) });
  await post("unlisted", { unlisted_at: at(-HOUR) });
  await post("expired", { expires_at: at(-HOUR) });
  await post("closingLater", { expires_at: at(48 * HOUR) });
  await post("keeper");
  await post("superseded", { superseded_at: at(-HOUR), superseded_by: ids.keeper });
  await post("employerShort", { ...employer(verified), description: "Short." });
  await post("unverified", employer(unverified));
  // A repeat in another part, in capitals: the newer one is listed.
  await post("repeatOld", { id: idIn("1"), title: `Zq${RUN} Twice`, posted_at: at(-48 * HOUR) });
  await post("repeatNew", { id: idIn("e"), title: `ZQ${RUN} TWICE`, posted_at: at(-HOUR) });
}, 60_000);

afterAll(async () => {
  const { error } = await admin.from("job_postings").delete().in("id", [...postings].reverse());
  if (error) console.error("[cleanup] postings:", error.message);
  await deleteTestOrgs(orgs);
  await deleteTestUsers(users);
});

describe("what the sitemap lists, asked of the database", () => {
  it("lists exactly the listable rows", async () => {
    const urls = new Set((await sitemap()).map((e) => e.url.split("/").pop()));
    const listed = Object.keys(ids).filter((name) => urls.has(ids[name])).sort();
    expect(listed).toEqual(["accents500", "closingLater", "employerShort", "keeper", "lines500", "long500", "plain", "repeatNew"]);
  });
});
