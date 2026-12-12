/**
 * PRICING-REPRICE-1 (migration 0286): the numbers in the catalog, the migration, the billing copy, the /vs pages and the Farah facts must all be the SAME numbers.
 *
 * No database: it reads the catalog constants and the text of the files that repeat them, so it runs everywhere, CI and a laptop with nothing reachable. The database-backed twin is
 * tests/billing/pricing-reprice-1.test.ts (live rows == catalog, old rows still pay out, renewals, a pass paid mid-checkout).
 *
 * WHY TEXT. Three of these places hold a price as prose ("credit packs from ₦1,499"). A repricing that updates the catalog and forgets one of them is the bug this file exists to catch: it
 * derives each figure from the catalog and compares, instead of typing the new number a second time.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CREDIT_PACKS, CREDIT_PACK_BUNDLE_CREDITS, PASSES, RETIRED_CREDIT_PACKS, TALENT_DIRECTORY_PLAN } from "@/lib/billing/catalog";
import { CREDIT_COSTS } from "@/lib/credits/costs";
import { perDayNgn } from "@/lib/passes/pass-timing";

const ROOT = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const naira = (n: number) => `₦${n.toLocaleString("en-NG")}`;

const MIGRATION = "supabase/migrations/0286_pricing_reprice_1.sql";
const ROLLBACK = "supabase/rollbacks/0286_pricing_reprice_1.rollback.sql";

/** The SQL without comment lines, one string per statement. */
function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

describe("the catalog says what the decision says", () => {
  it("exactly two packs on sale: Starter 12 credits for 1499, Plus 50 credits for 4999", () => {
    expect(CREDIT_PACKS).toEqual([
      { name: "Starter", credits: 12, price_ngn: 1499 },
      { name: "Plus", credits: 50, price_ngn: 4999 },
    ]);
  });

  it("the three passes: 5999 / 12999 / 29999, durations unchanged", () => {
    expect(PASSES).toEqual([
      { name: "7-Day Sprint Pass", duration_days: 7, price_ngn: 5999 },
      { name: "30-Day Pass", duration_days: 30, price_ngn: 12999 },
      { name: "90-Day Pass", duration_days: 90, price_ngn: 29999 },
    ]);
  });

  it("the Talent Directory plan is one typed constant: 199999 for 30 days", () => {
    expect(TALENT_DIRECTORY_PLAN).toEqual({ name: "Local Sourcing — Monthly", duration_days: 30, price_ngn: 199999 });
  });

  it("the per-day figures on the billing page are 857 / 433 / 333", () => {
    expect(PASSES.map((p) => perDayNgn(p.price_ngn, p.duration_days))).toEqual([857, 433, 333]);
  });

  it("the two packs that used to be Starter and Plus are retired by name, so a re-seed cannot put them back on sale", () => {
    expect(RETIRED_CREDIT_PACKS).toEqual(expect.arrayContaining(["Popular", "Power", "Starter (previous)", "Plus (previous)"]));
    for (const pack of CREDIT_PACKS) expect(RETIRED_CREDIT_PACKS, `${pack.name} is both on sale and retired`).not.toContain(pack.name);
  });

  it("the seed deactivates the retired names on every run (the script reads RETIRED_CREDIT_PACKS, not a list of its own)", () => {
    const seed = read("scripts/seed-catalog.ts");
    expect(seed).toMatch(/\.update\(\{ is_active: false \}\)\s*\.in\("name", RETIRED_CREDIT_PACKS\)/);
  });
});

describe("what Starter promises", () => {
  it("a cover letter costs 10 credits (the sentence 'enough for a cover letter' is only true while that holds)", () => {
    expect(CREDIT_COSTS.coverLetterRun).toBe(10);
  });

  it("12 credits is enough for a cover letter, and the pack's bundle is derived from the real costs", () => {
    const starter = CREDIT_PACKS.find((p) => p.name === "Starter")!;
    expect(starter.credits).toBeGreaterThanOrEqual(CREDIT_COSTS.coverLetterRun);
    expect(CREDIT_PACK_BUNDLE_CREDITS.Starter).toBe(starter.credits);
  });

  it("the billing page says it in the owner's words", () => {
    expect(read("src/components/billing/balance-panel.tsx")).toContain('Starter: "12 credits, enough for a cover letter. Credits never expire.",');
  });
});

describe("every action the pricing copy names is a priced action", () => {
  // phrase as it appears in the copy -> the CREDIT_COSTS key that prices it. A phrase with no key, or a key that was removed, fails here.
  const NAMED: Array<[string, string, keyof typeof CREDIT_COSTS]> = [
    ["src/components/billing/balance-panel.tsx", "tailoring", "tailoringRun"],
    ["src/components/billing/balance-panel.tsx", "cover letter", "coverLetterRun"],
    ["src/components/billing/balance-panel.tsx", "bullet rewrites", "bulletRewrite"],
    ["src/components/billing/balance-panel.tsx", "Auto-Apply", "autoApplySubmission"],
    ["src/components/billing/balance-panel.tsx", "scholarship checks", "scholarshipEligibilityCheck"],
    ["src/components/billing/balance-panel.tsx", "SOP drafts", "scholarshipSopDraft"],
    ["src/components/billing/balance-panel.tsx", "Directory resume review", "talentDirectoryVerification"],
    ["src/components/billing/pass-cards.tsx", "Template unlocks", "templateUnlock"],
    ["src/components/billing/pass-cards.tsx", "Talent Directory", "talentDirectoryVerification"],
  ];

  it.each(NAMED)("%s names %s, priced by CREDIT_COSTS.%s", (file, phrase, key) => {
    expect(read(file), `${file} no longer says "${phrase}"`).toContain(phrase);
    expect(CREDIT_COSTS[key], `CREDIT_COSTS.${key} must be a positive price`).toBeGreaterThan(0);
  });
});

describe("the /vs pages quote the catalog, not a number of their own", () => {
  const cheapestPack = Math.min(...CREDIT_PACKS.map((p) => p.price_ngn));
  const sprintPass = PASSES.find((p) => p.duration_days === 7)!.price_ngn;

  it("jobright: 'credit packs from <cheapest pack>, or a Pass from <cheapest pass>'", () => {
    expect(read("src/app/vs/jobright/page.tsx")).toContain(`NGN credit packs from ${naira(cheapestPack)}, or a Pass from ${naira(sprintPass)} —`);
  });

  it("jobcopilot: the same two figures in the comparison row", () => {
    expect(read("src/app/vs/jobcopilot/page.tsx")).toContain(`then NGN credit packs from ${naira(cheapestPack)} or a Pass from ${naira(sprintPass)}"`);
  });

  it("jobcopilot: the 7-Day Pass in the prose is the catalog's 7-day price", () => {
    expect(read("src/app/vs/jobcopilot/page.tsx")).toContain(`our 7-Day Pass (${naira(sprintPass)})`);
  });

  it("neither page still carries a retired price", () => {
    const both = read("src/app/vs/jobright/page.tsx") + read("src/app/vs/jobcopilot/page.tsx");
    for (const old of ["₦2,500", "₦6,500", "₦13,500", "₦30,000"]) expect(both, `${old} is a price that was retired`).not.toContain(old);
  });
});

describe("migration 0286 is the catalog, and it deletes nothing", () => {
  const sql = read(MIGRATION);
  const stmts = statements(sql);

  it("has no DELETE, DROP, TRUNCATE or ALTER, and never writes credits or price_ngn on credit_packs except in the one INSERT", () => {
    for (const s of stmts) {
      expect(s, s).not.toMatch(/^(delete|drop|truncate|alter)\b/i);
      if (/^update public\.credit_packs/i.test(s)) expect(s, `a pack UPDATE must not set credits or price: ${s}`).not.toMatch(/set[^w]*\b(credits|price_ngn)\s*=/i);
    }
  });

  it("renames the OLD Starter and Plus only where they still hold their old credits and price, and hides them", () => {
    const renames = stmts.filter((s) => /^update public\.credit_packs set name = /i.test(s));
    expect(renames).toEqual([
      "update public.credit_packs set name = 'Starter (previous)', is_active = false where name = 'Starter' and credits = 20 and price_ngn = 2500",
      "update public.credit_packs set name = 'Plus (previous)', is_active = false where name = 'Plus' and credits = 50 and price_ngn = 5000",
    ]);
    for (const old of ["Starter (previous)", "Plus (previous)"]) expect(RETIRED_CREDIT_PACKS).toContain(old);
  });

  it("inserts exactly the catalog's two packs, on conflict do nothing", () => {
    const insert = stmts.find((s) => /^insert into public\.credit_packs .* values /i.test(s));
    expect(insert, "no INSERT ... VALUES into credit_packs").toBeDefined();
    expect(insert).toMatch(/on conflict \(name\) do nothing$/i);
    const rows = [...insert!.matchAll(/\('([^']+)',\s*(\d+),\s*(\d+),\s*true\)/g)].map((m) => ({ name: m[1], credits: Number(m[2]), price_ngn: Number(m[3]) }));
    expect(rows).toEqual([...CREDIT_PACKS]);
  });

  it("where there was no old pack to rename, the hidden row is added with the OLD values and inactive, only if its name is free", () => {
    const hidden = stmts.filter((s) => /^insert into public\.credit_packs .* select /i.test(s));
    expect(hidden).toEqual([
      "insert into public.credit_packs (name, credits, price_ngn, is_active) select 'Starter (previous)', 20, 2500, false where not exists (select 1 from public.credit_packs where name = 'Starter (previous)')",
      "insert into public.credit_packs (name, credits, price_ngn, is_active) select 'Plus (previous)', 50, 5000, false where not exists (select 1 from public.credit_packs where name = 'Plus (previous)')",
    ]);
  });

  it("updates each pass in place by name, guarded to its old price, to the catalog's new price (duration never mentioned)", () => {
    const OLD: Record<string, number> = { "7-Day Sprint Pass": 6500, "30-Day Pass": 13500, "90-Day Pass": 30000 };
    const updates = stmts.filter((s) => /^update public\.passes/i.test(s));
    expect(updates).toHaveLength(PASSES.length);
    for (const p of PASSES) {
      expect(updates, p.name).toContain(`update public.passes set price_ngn = ${p.price_ngn} where name = '${p.name}' and price_ngn = ${OLD[p.name]}`);
    }
    for (const u of updates) expect(u).not.toMatch(/duration_days/i);
  });

  it("updates the Talent Directory plan in place to the code constant, guarded to its old price, duration untouched", () => {
    const updates = stmts.filter((s) => /^update public\.talent_directory_plans/i.test(s));
    expect(updates).toEqual([
      `update public.talent_directory_plans set price_ngn = ${TALENT_DIRECTORY_PLAN.price_ngn} where name = '${TALENT_DIRECTORY_PLAN.name}' and price_ngn = 200000`,
    ]);
  });

  it("touches no table outside the catalog", () => {
    const touched = new Set(stmts.map((s) => /^(?:update|insert into|delete from)\s+(public\.\w+)/i.exec(s)?.[1]).filter(Boolean));
    expect([...touched].sort()).toEqual(["public.credit_packs", "public.passes", "public.talent_directory_plans"]);
  });

  it("has a rollback that undoes each price, and is not in the migrations directory", () => {
    expect(existsSync(join(ROOT, ROLLBACK))).toBe(true);
    const rb = statements(read(ROLLBACK)).join("\n");
    for (const [name, now, was] of [["7-Day Sprint Pass", 5999, 6500], ["30-Day Pass", 12999, 13500], ["90-Day Pass", 29999, 30000]] as const) {
      expect(rb).toContain(`update public.passes set price_ngn = ${was} where name = '${name}' and price_ngn = ${now}`);
    }
    expect(rb).toContain("update public.talent_directory_plans set price_ngn = 200000");
    expect(rb).toContain("name = 'Starter', is_active = true where name = 'Starter (previous)' and credits = 20 and price_ngn = 2500");
    expect(rb).toContain("name = 'Plus',    is_active = true where name = 'Plus (previous)'    and credits = 50 and price_ngn = 5000".replace(/\s+/g, " "));
  });
});
