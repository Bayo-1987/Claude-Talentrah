import { COUNTRY_DISPLAY_NAMES, compareCountryNames } from "@/lib/jobs/countries";
import type { AdminSegmentKey, AdminSegmentParams } from "@/lib/notifications/contract";

/**
 * The entries an admin message can be aimed at by country (migration 0280): the 250 country names in src/lib/jobs/countries.ts (the names signup stores in profiles.country), filed A to Z with
 * accents ignored, then two entries of their own.
 *
 *   "No country set"  the profile has no country (null, empty, or only whitespace)
 *   "Other"           the profile has a value that is not one of the 250 names (including the literal "Other" and old spellings)
 *
 * Every person is in exactly one of: a listed country, No country set, Other. So choosing all 252 reaches the same people as the Everyone audience.
 *
 * No zod and no server-only import, so the compose form (a client component) can render it.
 */
export const NO_COUNTRY_SET = "No country set";
export const OTHER_COUNTRY = "Other";

export const MESSAGE_COUNTRIES: readonly string[] = [...COUNTRY_DISPLAY_NAMES].sort(compareCountryNames);
export const MESSAGE_COUNTRY_ENTRIES: readonly string[] = [...MESSAGE_COUNTRIES, NO_COUNTRY_SET, OTHER_COUNTRY];

const SET: ReadonlySet<string> = new Set(MESSAGE_COUNTRY_ENTRIES);

/** Exactly one of the 252 entries: case-sensitive and untrimmed, because it is what the form submits. */
export function isMessageCountryEntry(value: unknown): value is string {
  return typeof value === "string" && SET.has(value);
}

/** The countries a message is aimed at: the new list, or the old single country read as a list of one. */
export function audienceCountries(params: AdminSegmentParams | null | undefined): string[] {
  if (!params) return [];
  if (Array.isArray(params.countries)) return [...params.countries];
  return typeof params.country === "string" && params.country.trim() !== "" ? [params.country] : [];
}

const SEGMENT_WORDS: Record<AdminSegmentKey, string> = {
  everyone: "Everyone",
  seekers: "Job seekers",
  employers: "Employers",
  verified_employers: "Verified employers",
  inactive_seekers: "Job seekers who have not visited lately",
  signed_up_since: "People who signed up since a date",
  country: "People in the countries chosen",
  self_test: "Only the person who wrote it (a test)",
  test_accounts: "The test accounts on the owner's list",
};

/** The audience in words, and the full list of countries when there is one. */
export function describeAudience(key: AdminSegmentKey, params: AdminSegmentParams | null | undefined): { summary: string; items: string[] } {
  if (key !== "country") return { summary: SEGMENT_WORDS[key] ?? key, items: [] };
  const items = audienceCountries(params);
  if (items.length === MESSAGE_COUNTRY_ENTRIES.length && MESSAGE_COUNTRY_ENTRIES.every((e) => items.includes(e))) {
    return { summary: "Every country, No country set and Other (the same people as Everyone)", items };
  }
  if (items.length === 0) return { summary: "No country chosen", items };
  if (items.length === 1) return { summary: items[0], items };
  if (items.length === 2 && items.includes(NO_COUNTRY_SET)) return { summary: `${items.find((i) => i !== NO_COUNTRY_SET)} and ${NO_COUNTRY_SET}`, items };
  return { summary: `${items.length} countries`, items };
}
