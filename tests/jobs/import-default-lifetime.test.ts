/**
 * IMPORT-LIFETIME-7D (owner decision, 26 Dec 2026): a sheet-imported job with NO STATED deadline closes after 7 days, not 30. A stated deadline does not change, and neither do employer-posted or
 * feed-ingested jobs. The boundary at exactly 7 days, against the sweep itself, is in stale-sweep-batch.test.ts.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { buildPlan, DEFAULT_LIFETIME_DAYS } from "@/lib/jobs/sheet-import/plan";
import { SHEET_NO_DEADLINE_DAYS } from "@/lib/jobs/lifecycle";
import { DEFAULT_NEW_POSTING_EXPIRY_DAYS } from "@/lib/employer/expiry-input";

const DAY = 86_400_000;
const HEADER = ["id", "origin", "method", "title", "company", "location", "salary", "date_posted", "deadline", "summary", "description", "requirements", "qualifications", "apply_email", "apply_phone", "apply_link", "apply_text"];
const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
const sheet = (rows: Record<string, string>[]) => [HEADER.join(","), ...rows.map((r) => HEADER.map((h) => quote(r[h] ?? "")).join(","))].join("\r\n") + "\r\n";
const row = (n: number, over: Record<string, string>) => ({
  id: String(n), origin: "recheck", method: "Link", title: `Role ${n}`, company: `Company ${n}`, location: "Lagos", date_posted: "2 Nov 2026", deadline: "",
  summary: `Summary ${n}.`, apply_link: `https://careers.example.test/jobs/${n}`, apply_text: `Apply at the link ${n}.`, ...over,
});
const NOW = new Date("2026-11-03T12:34:56.789Z");
const plan = buildPlan(
  sheet([
    row(1, { deadline: "" }),
    row(2, { deadline: "Not Specified" }),
    // A date posted long before the import: the 7 days run from the import, not from the posting date.
    row(3, { date_posted: "1 Sep 2026" }),
    row(4, { deadline: "20th November, 2026" }),
    row(5, { deadline: "5th November, 2026" }),
    row(6, { deadline: "30th December, 2026" }),
  ]),
  { now: NOW },
);
const byTitle = (t: string) => plan.items.find((i) => i.insert.title === t)!.insert;

describe("a sheet row with no stated deadline", () => {
  it("POSITIVE CONTROL: all six rows are planned", () => {
    expect(plan.items).toHaveLength(6);
  });
  it("closes exactly 7 days after the import, and says the date is a default", () => {
    for (const t of ["Role 1", "Role 2", "Role 3"]) {
      expect(byTitle(t).expires_at, t).toBe(new Date(NOW.getTime() + 7 * DAY).toISOString());
      expect(byTitle(t).expires_at_source, t).toBe("default");
    }
  });
  it("the constant is 7", () => {
    expect(DEFAULT_LIFETIME_DAYS).toBe(7);
  });
});

describe("a stated deadline is unchanged, whether it is later or sooner than 7 days", () => {
  it.each([
    ["Role 4", "2026-11-20T22:59:59.000Z"],
    ["Role 5", "2026-11-05T22:59:59.000Z"],
    ["Role 6", "2026-12-30T22:59:59.000Z"],
  ])("%s keeps %s and is 'stated'", (title, expected) => {
    expect(byTitle(title).expires_at).toBe(expected);
    expect(byTitle(title).expires_at_source).toBe("stated");
  });
});

describe("one constant", () => {
  const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
  it("the dry run's threshold is the importer's constant, not a second number", () => {
    expect(SHEET_NO_DEADLINE_DAYS).toBe(DEFAULT_LIFETIME_DAYS);
    expect(read("src/lib/jobs/lifecycle.ts")).toMatch(/export const SHEET_NO_DEADLINE_DAYS = DEFAULT_LIFETIME_DAYS;/);
  });
  it("the admin import note states the same number", () => {
    expect(read("docs/admin-jobs-import.md")).toContain(`${DEFAULT_LIFETIME_DAYS} days after the import`);
  });
});

describe("employer-posted and feed-ingested jobs are not touched", () => {
  it("an employer's own default stays 30 days", () => {
    expect(DEFAULT_NEW_POSTING_EXPIRY_DAYS).toBe(30);
  });
  it("only the sheet importer, its script and the dry run use the constant", () => {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name) && readFileSync(full, "utf8").includes("DEFAULT_LIFETIME_DAYS")) users.push(full.split(path.sep).join("/"));
      }
    };
    walk("src");
    walk("scripts");
    expect(users.sort()).toEqual(["scripts/import-jobs-sheet.ts", "src/lib/jobs/lifecycle.ts", "src/lib/jobs/sheet-import/plan.ts"]);
  });
});
