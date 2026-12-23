/**
 * FEED-LATENCY-1 phase 2, PR A: the counting rule of the search suggestions.
 *
 * A row counts once for each distinct value in its OWN title, company or location parts, compared after lowercasing. It used to be a substring scan of every
 * row's title, company, location and skills, once for every distinct value: that is what made the step grow with rows x values. Every name here is invented.
 */
import { describe, expect, it } from "vitest";
import { buildSuggestionIndex, type Suggestion, type SuggestionKind } from "@/lib/jobs/search-suggestions";

const row = (title: string, company_name: string, location: string | null, skills: string[] = []) => ({ title, company_name, location, structured_jd: { skills } });
const count = (index: Suggestion[], kind: SuggestionKind, value: string) => index.find((s) => s.kind === kind && s.value === value)?.count;

describe("a row counts once for each distinct value in its own field", () => {
  it("titles: not a longer title, a company name or a skill that contains the value", () => {
    const index = buildSuggestionIndex([
      row("Engineer", "Acme", "Lagos"),
      row("engineer", "Beta", "Accra"),
      row("Senior Engineer", "Acme", "Lagos"),
      row("Analyst", "Engineer Partners", "Lagos", ["engineer"]),
    ]);
    // Two rows are titled Engineer in either case. Both spellings stay listed, as before, and each shows the same number.
    expect(count(index, "title", "Engineer")).toBe(2);
    expect(count(index, "title", "engineer")).toBe(2);
    expect(count(index, "title", "Senior Engineer")).toBe(1);
  });

  it("companies: not a title, a location or a longer company name that contains the value", () => {
    const index = buildSuggestionIndex([
      row("Moniepoint Support Lead", "Acme", "Lagos"),
      row("Analyst", "Moniepoint", "Lagos"),
      row("Analyst", "Moniepoint Group", "Moniepoint Way"),
    ]);
    expect(count(index, "company", "Moniepoint")).toBe(1);
    expect(count(index, "company", "Moniepoint Group")).toBe(1);
  });

  it("locations: each semicolon part is its own value, and a part that only contains the value is not it", () => {
    const index = buildSuggestionIndex([
      row("A", "B", "Lagos, Nigeria"),
      row("A", "B", "Lagos, Nigeria"),
      row("A", "B", "Remote, Lagos, Nigeria"),
      row("A", "B", "Lagos, Nigeria; Remote, Nigeria"),
    ]);
    expect(count(index, "location", "Lagos, Nigeria")).toBe(3);
    expect(count(index, "location", "Remote, Lagos, Nigeria")).toBe(1);
    expect(count(index, "location", "Remote, Nigeria")).toBe(1);
  });

  it("a row that repeats a location part counts once", () => {
    const index = buildSuggestionIndex([row("A", "B", "Lagos; lagos ; Lagos"), row("Lagos Desk Officer", "B", "Accra")]);
    expect(count(index, "location", "Lagos")).toBe(1);
    expect(count(index, "location", "lagos")).toBe(1);
  });

  it("lists nothing for a blank or missing field", () => {
    expect(buildSuggestionIndex([row("  ", "", null), row("A", "B", " ; ")]).map((s) => `${s.kind}:${s.value}`)).toEqual(["title:A", "company:B"]);
  });
});

describe("the number of distinct values", () => {
  it("is titles plus companies plus locations, counted before the 200-per-kind cap", () => {
    const rows = Array.from({ length: 250 }, (_, i) => row(`Title ${i}`, `Company ${i % 3}`, `City ${i % 2}; City ${i % 2}`));
    const seen: number[] = [];
    const index = buildSuggestionIndex(rows, { onDistinctValues: (n) => seen.push(n) });
    expect(seen).toEqual([250 + 3 + 2]);
    expect(index.filter((s) => s.kind === "title")).toHaveLength(200);
  });
});

describe("order: more postings first, then alphabetical, then by character code", () => {
  const rows = [row("Cedar", "Zed", "Kano"), row("apple", "Zed", "Kano"), row("Banana", "Zed", "Kano"), row("Banana", "Zed", "Kano")];
  const titles = (index: Suggestion[]) => index.filter((s) => s.kind === "title").map((s) => s.value);

  it("the same input gives the same order twice", () => {
    expect(buildSuggestionIndex(rows)).toEqual(buildSuggestionIndex(rows));
    expect(titles(buildSuggestionIndex(rows))).toEqual(["Banana", "apple", "Cedar"]);
  });

  it("two values the alphabet cannot separate keep one order whatever order the rows arrive in", () => {
    // The same word typed as one character and as a letter plus an accent: localeCompare calls them equal.
    const composed = "Caf\u00e9 Lead";
    const decomposed = "Cafe\u0301 Lead";
    expect(composed.localeCompare(decomposed)).toBe(0);
    const forwards = [row(composed, "Zed", "Kano"), row(decomposed, "Zed", "Kano")];
    expect(titles(buildSuggestionIndex(forwards))).toEqual(titles(buildSuggestionIndex([...forwards].reverse())));
  });
});

describe("cost grows with the rows, not with rows times values", () => {
  /** Counted, never timed: every read of a row's field and every substring search made while the index is built, on rows whose values are all different. */
  function work(rowCount: number) {
    let reads = 0;
    let searches = 0;
    const rows = Array.from({ length: rowCount }, (_, i) =>
      new Proxy(row(`Title ${i}`, `Company ${i}`, `City ${i}, Land`), {
        get(target, property) {
          if (property in target) reads += 1;
          return target[property as keyof typeof target];
        },
      }),
    );
    const { includes, indexOf } = String.prototype;
    String.prototype.includes = function (this: string, ...args: Parameters<typeof includes>) {
      searches += 1;
      return includes.apply(this, args);
    };
    String.prototype.indexOf = function (this: string, ...args: Parameters<typeof indexOf>) {
      searches += 1;
      return indexOf.apply(this, args);
    };
    try {
      buildSuggestionIndex(rows);
    } finally {
      String.prototype.includes = includes;
      String.prototype.indexOf = indexOf;
    }
    return { reads, searches };
  }

  it("twice the rows is at most twice the work, and each row is looked at a few times only", () => {
    const small = work(200);
    const large = work(400);
    expect(small.reads).toBeGreaterThanOrEqual(200);
    expect(large.reads + large.searches).toBeLessThanOrEqual(2 * (small.reads + small.searches));
    expect(small.reads + small.searches).toBeLessThanOrEqual(10 * 200);
  });
});
