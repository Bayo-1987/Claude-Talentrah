/**
 * The batched stale sweep against a real database and API (INGEST-SWEEP-BATCH): the id read, the batch update with the predicate and an id list together, and the
 * ordering are only proven by the real server. The fixtures are old manual imports, so no recent-window reader on a shared test database sees them.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { closeStaleExternalPostings } from "@/lib/jobs/expiry";
import { admin } from "../support/auth";
import { mustDelete } from "../support/teardown";

const SOURCE = `manual-sweep-batch-test-${randomUUID().slice(0, 8)}`;
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

function fixture(over: Record<string, unknown>) {
  return {
    source_type: "external" as const,
    company_name: "SWEEP-BATCH-TEST Co",
    title: "SWEEP-BATCH-TEST Role",
    description: "Fixture posting owned by tests/jobs/external-staleness-sweep-batch-db.",
    structured_jd: {},
    status: "open" as const,
    posted_at: daysFromNow(-90),
    last_checked_at: daysFromNow(-90),
    dedup_fingerprint: randomUUID(),
    external_source: SOURCE,
    external_url: `https://example.test/${randomUUID()}`,
    expires_at: daysFromNow(-1),
    ...over,
  };
}

async function countByStatus(status: "open" | "closed") {
  const { count, error } = await admin.from("job_postings").select("id", { count: "exact", head: true }).eq("external_source", SOURCE).eq("status", status);
  if (error) throw new Error(error.message);
  return count;
}

afterAll(async () => {
  await mustDelete("job_postings", admin.from("job_postings").delete().eq("external_source", SOURCE));
});

describe("the stale sweep against a real database", () => {
  it("closes several batches of expired manual rows with one closed_at, leaves unexpired ones, and reports the true count", async () => {
    const expired = Array.from({ length: 450 }, (_, i) => fixture({ expires_at_source: ["stated", "default", null][i % 3] }));
    const kept = [fixture({ expires_at: daysFromNow(30) }), fixture({ expires_at: null })];
    const { error } = await admin.from("job_postings").insert([...expired, ...kept]);
    if (error) throw new Error(error.message);

    const now = new Date();
    const swept = await closeStaleExternalPostings(now);

    expect(swept.failures).toBeUndefined();
    expect(swept.closed).toBe(swept.ids.length);
    expect(await countByStatus("closed")).toBe(450);
    expect(await countByStatus("open")).toBe(2);
    const { data, error: readError } = await admin.from("job_postings").select("closed_at").eq("external_source", SOURCE).eq("status", "closed");
    if (readError) throw new Error(readError.message);
    expect(new Set(data!.map((row) => new Date(row.closed_at!).getTime()))).toEqual(new Set([now.getTime()]));
  });
});
