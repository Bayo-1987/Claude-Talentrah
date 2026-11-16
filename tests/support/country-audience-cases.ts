/**
 * One table of profiles and audiences, shared by the DATABASE test of migration 0280 and the test of the in-memory database (the fake), so the two cannot drift: the fake must answer every
 * case exactly as the database does. No test lives here.
 *
 * A profile's country is one of: a listed country (spelled any way the case-insensitive trimmed match accepts), blank (null, empty, or only whitespace of any kind), or OTHER (a non-blank value
 * that is not a listed name, which includes the literal "Other" and old spellings). Two profiles are never in any audience: one whose deletion is pending and one that is a QA account.
 */
export type CountryRow = {
  n: number;
  /** The profile's country exactly as stored. */
  value: string | null;
  group: "blank" | "listed" | "other";
  /** Left out of every audience whatever its country is. */
  excluded?: "deleting" | "qa";
};

export const ROWS: readonly CountryRow[] = [
  { n: 1, value: null, group: "blank" },
  { n: 2, value: "", group: "blank" },
  { n: 3, value: "   ", group: "blank" },
  { n: 4, value: "\t", group: "blank" },
  { n: 5, value: "\n", group: "blank" },
  { n: 6, value: " ", group: "blank" },
  { n: 7, value: "Other", group: "other" },
  { n: 8, value: " other ", group: "other" },
  { n: 9, value: "UK", group: "other" },
  { n: 10, value: "Nigerien", group: "other" },
  { n: 11, value: "Nigeria", group: "listed" },
  { n: 12, value: "  nigeria ", group: "listed" },
  { n: 13, value: "Ghana", group: "listed" },
  { n: 14, value: "Côte d'Ivoire", group: "listed" },
  { n: 15, value: "Åland Islands", group: "listed" },
  { n: 16, value: "Kenya", group: "listed", excluded: "deleting" },
  { n: 17, value: "Nigeria", group: "listed", excluded: "qa" },
  // The known edge: the trimmed match strips spaces only (as it always did), so a value padded with a tab is not the listed name; it is OTHER.
  { n: 18, value: "\tNigeria", group: "other" },
];

export const IN_AUDIENCE = ROWS.filter((r) => !r.excluded).map((r) => r.n);

export const NO_COUNTRY = "No country set";
export const OTHER = "Other";

/** `countries` lists and the people (row numbers) each must return, on the table above. */
export const LIST_CASES: ReadonlyArray<{ name: string; countries: string[]; expect: number[] }> = [
  { name: "one listed country", countries: ["Nigeria"], expect: [11, 12] },
  { name: "the same country spelled in lower case with padding", countries: ["  nigeria "], expect: [11, 12] },
  { name: "No country set: null, empty, spaces, tab, line break, no-break space", countries: [NO_COUNTRY], expect: [1, 2, 3, 4, 5, 6] },
  { name: "Other: the literal Other, padded other, off-list spellings, a tab-padded listed name", countries: [OTHER], expect: [7, 8, 9, 10, 18] },
  { name: "a listed country with Other is the union and NOT another listed country", countries: ["Nigeria", OTHER], expect: [11, 12, 7, 8, 9, 10, 18] },
  { name: "two listed countries", countries: ["Nigeria", "Ghana"], expect: [11, 12, 13] },
  { name: "accented listed names", countries: ["Côte d'Ivoire", "Åland Islands"], expect: [14, 15] },
  { name: "a name twice is the same as once", countries: ["Nigeria", "nigeria"], expect: [11, 12] },
  { name: "No country set with a listed country", countries: [NO_COUNTRY, "Ghana"], expect: [1, 2, 3, 4, 5, 6, 13] },
  { name: "a listed country nobody has", countries: ["Iceland"], expect: [] },
];

/** Legacy single-country params, which must resolve exactly as they did before 0280. */
export const LEGACY_CASES: ReadonlyArray<{ name: string; params: Record<string, string>; expect: number[] }> = [
  { name: "legacy country", params: { country: "Nigeria" }, expect: [11, 12] },
  { name: "legacy country in lower case with padding", params: { country: "  nigeria " }, expect: [11, 12] },
  { name: "legacy 'other' selects nobody", params: { country: "other" }, expect: [] },
  { name: "legacy 'Other' selects nobody", params: { country: "Other" }, expect: [] },
  { name: "legacy empty selects nobody", params: { country: "" }, expect: [] },
  { name: "legacy off-list text matches only that exact (trimmed, lower-cased) text", params: { country: "uk" }, expect: [9] },
];

/** Parameter sets the database refuses (SQLSTATE 22023). */
export const REFUSED: ReadonlyArray<{ name: string; params: unknown }> = [
  { name: "an empty list", params: { countries: [] } },
  { name: "not an array", params: { countries: "Nigeria" } },
  { name: "a number in the list", params: { countries: [1] } },
  { name: "a null in the list", params: { countries: [null] } },
  { name: "an empty string in the list", params: { countries: [""] } },
  { name: "a blank string in the list", params: { countries: ["   "] } },
  { name: "a name that is not on the list", params: { countries: ["Atlantis"] } },
  { name: "both country and countries", params: { country: "Nigeria", countries: ["Nigeria"] } },
  { name: "253 entries", params: { countries: Array.from({ length: 253 }, () => "Nigeria") } },
  { name: "an unknown key", params: { limit: 5 } },
  { name: "an unknown key next to countries", params: { countries: ["Nigeria"], limit: 5 } },
];

/** A SQL expression for a text value that survives any character (control characters, no-break space, accents). */
export function sqlText(value: string | null): string {
  if (value === null) return "null";
  return `convert_from(decode('${Buffer.from(value, "utf8").toString("hex")}', 'hex'), 'UTF8')`;
}
