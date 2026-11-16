/**
 * The "countries" audience on /admin/messages/new: a searchable multi-select of the 250 countries signup stores, plus "No country set" and "Other", with a Select all that reaches the same
 * people as the Everyone audience. The plan is reports/S3/2026-11-16-country-multiselect-plan-r2.md; the database half is tests/supabase/migration-0280-audience-countries.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposeForm } from "@/components/admin/messages/compose-form";
import { CountryMultiSelect } from "@/components/admin/messages/country-multiselect";
import { MessageDetailView, type MessageActions } from "@/components/admin/messages/message-views";
import { emptyOutcomeCounts } from "@/components/admin/messages/outcome-counts";
import { SELECT_ALL_NOTE, clearAll, filterEntries, selectAll, selectionSummary, toggleEntry } from "@/components/admin/messages/country-select-core";
import { COUNTRY_DISPLAY_NAMES, compareCountryNames } from "@/lib/jobs/countries";
import { SIGNUP_COUNTRIES } from "@/lib/auth/countries";
import { MESSAGE_COUNTRIES, MESSAGE_COUNTRY_ENTRIES, NO_COUNTRY_SET, OTHER_COUNTRY, audienceCountries, describeAudience, isMessageCountryEntry } from "@/lib/admin/messages/countries";
import { MessagingError } from "@/lib/admin/messages/errors";
import { createMessagingService, validateCompose, type ComposeInput } from "@/lib/admin/messages/service";
import type { AdminMessageRow } from "@/lib/notifications/contract";
import { makeWorld } from "../admin-messages/support";

const h = vi.hoisted(() => ({ service: null as unknown, composed: [] as unknown[] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT:${to}`); } }));
vi.mock("@/lib/admin/require-admin", () => ({
  requirePermission: async () => ({ adminId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "creator.operator@example.test", displayName: null, permissions: ["user_messaging"] }),
}));
vi.mock("@/lib/admin/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/messages")>()),
  getMessagingService: () => ({
    compose: async (actor: unknown, input: unknown) => {
      h.composed.push(input);
      return (h.service as { compose: (a: unknown, i: unknown) => Promise<string> }).compose(actor, input);
    },
  }),
}));
vi.mock("@/lib/notifications/admin-messages", () => ({ sendAdminMessageEmail: async () => ({}) }));
vi.mock("@/app/admin/(protected)/messages/test-send", () => ({ sendTestEmail: async () => "ok" }));

const { composeAction } = await import("@/app/admin/(protected)/messages/actions");

const noop = async () => ({ status: "idle" as const });
const IDLE = { status: "idle" as const };
const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of typeof v === "string" ? [v] : v) f.append(k, one);
  return f;
};
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const BASE: ComposeInput = { kind: "service_announcement", title: "t", body: "b", linkPath: null, channels: ["inapp"], segmentKey: "country", segmentParams: { countries: ["Nigeria"] }, consentLine: null };

describe("the list the form offers", () => {
  it("is the 250 country names signup stores, A to Z, then 'No country set' and 'Other': 252 entries", () => {
    expect(MESSAGE_COUNTRIES).toHaveLength(250);
    expect(MESSAGE_COUNTRIES).toEqual([...COUNTRY_DISPLAY_NAMES].sort(compareCountryNames));
    expect(MESSAGE_COUNTRY_ENTRIES).toHaveLength(252);
    expect(MESSAGE_COUNTRY_ENTRIES.slice(-2)).toEqual([NO_COUNTRY_SET, OTHER_COUNTRY]);
    expect(NO_COUNTRY_SET).toBe("No country set");
    expect(OTHER_COUNTRY).toBe("Other");
    expect(new Set(MESSAGE_COUNTRY_ENTRIES).size).toBe(252);
  });
  it("every country name is one profile.country can hold (the sign-up list), spelled the same", () => {
    const profileNames = new Set(SIGNUP_COUNTRIES);
    for (const name of MESSAGE_COUNTRIES) expect(profileNames.has(name), name).toBe(true);
  });
  it("accepts exactly those entries, case-sensitively", () => {
    for (const e of MESSAGE_COUNTRY_ENTRIES) expect(isMessageCountryEntry(e), e).toBe(true);
    for (const bad of ["Atlantis", "nigeria", " Nigeria", "no country set", "other", "", "UK"]) expect(isMessageCountryEntry(bad), bad).toBe(false);
    expect(isMessageCountryEntry(5)).toBe(false);
  });
});

describe("the audience of a message, old rows and new", () => {
  it("an old row's single country reads as a list of one", () => {
    expect(audienceCountries({ country: "Nigeria" })).toEqual(["Nigeria"]);
    expect(audienceCountries({ countries: ["Nigeria", "Ghana"] })).toEqual(["Nigeria", "Ghana"]);
    expect(audienceCountries({})).toEqual([]);
    expect(audienceCountries({ country: "" })).toEqual([]);
  });
  it("is described in words", () => {
    expect(describeAudience("country", { country: "Nigeria" }).summary).toBe("Nigeria");
    expect(describeAudience("country", { countries: ["Nigeria", "Ghana", "Kenya"] }).summary).toBe("3 countries");
    expect(describeAudience("country", { countries: ["Nigeria", NO_COUNTRY_SET] }).summary).toBe("Nigeria and No country set");
    expect(describeAudience("country", { countries: [...MESSAGE_COUNTRY_ENTRIES] }).summary).toBe("Every country, No country set and Other (the same people as Everyone)");
    expect(describeAudience("everyone", {}).summary).toBe("Everyone");
    expect(describeAudience("country", { countries: ["Nigeria", "Ghana", "Kenya"] }).items).toEqual(["Nigeria", "Ghana", "Kenya"]);
  });
  it("shows on the message page", () => {
    const row: AdminMessageRow = {
      id: "m1", kind: "service_announcement", title: "T", body: "B", link_path: null, channels: ["inapp"], segment_key: "country", segment_params: { countries: ["Nigeria", "Ghana"] }, consent_line: null,
      status: "draft", requires_approval: true, audience_count: 0, sent_count: 0, failed_count: 0, skipped_count: 0, kind_confirmed_by_approver: null, created_by: null, created_by_email: "a@example.test",
      approved_by: null, approved_by_email: null, sent_started_at: null, created_at: "2026-11-16T10:00:00Z",
    };
    const actions: MessageActions = { prepare: noop, testSend: noop, submit: noop, approve: noop, cancel: noop, send: noop, continueEmail: noop, resume: noop };
    const view = (m: AdminMessageRow) => renderToStaticMarkup(<MessageDetailView message={m} counts={{ inapp: 0, push: 0, email: 0, queuedEmail: 0 }} outcomes={emptyOutcomeCounts()} limits={{ cap24h: 1, ceilingMonth: 1, sentLast24h: 0, sentThisMonth: 0 }} switches={{ sendPathOpen: true, promotionsOn: true, emailOn: true }} events={[]} actions={actions} />);
    expect(view(row)).toContain("Audience: 2 countries");
    expect(view({ ...row, segment_params: { country: "Nigeria" } })).toContain("Audience: Nigeria");
    expect(view({ ...row, segment_key: "everyone", segment_params: {} })).toContain("Audience: Everyone");
  });
});

describe("the multi-select's behaviour (pure, so it is tested without a browser)", () => {
  const all = MESSAGE_COUNTRY_ENTRIES;
  it("search folds case and accents and finds the extras", () => {
    expect(filterEntries(all, "")).toHaveLength(252);
    expect(filterEntries(all, "no c")).toContain(NO_COUNTRY_SET);
    expect(filterEntries(all, "COTE")).toContain("Côte d'Ivoire");
    expect(filterEntries(all, "aland")).toContain("Åland Islands");
    expect(filterEntries(all, "nigeria")).toEqual(expect.arrayContaining(["Nigeria"]));
    expect(filterEntries(all, "zzzz")).toEqual([]);
    expect(filterEntries(all, "  other ")).toContain(OTHER_COUNTRY);
  });
  it("Select all ticks every one of the 252, both extras included; Clear unticks them", () => {
    const picked = selectAll(all);
    expect(picked).toHaveLength(252);
    expect(picked).toContain(NO_COUNTRY_SET);
    expect(picked).toContain(OTHER_COUNTRY);
    expect(clearAll()).toEqual([]);
  });
  it("toggling adds and removes one entry and keeps the list order", () => {
    let s: string[] = [];
    s = toggleEntry(all, s, "Ghana");
    s = toggleEntry(all, s, "Nigeria");
    s = toggleEntry(all, s, NO_COUNTRY_SET);
    expect(s).toEqual(["Ghana", "Nigeria", NO_COUNTRY_SET]);
    expect(toggleEntry(all, s, "Ghana")).toEqual(["Nigeria", NO_COUNTRY_SET]);
    expect(toggleEntry(all, s, "Atlantis")).toEqual(s);
  });
  it("the summary says how many are chosen and when that is everything", () => {
    expect(selectionSummary([], 252)).toBe("None chosen");
    expect(selectionSummary(["Nigeria"], 252)).toBe("1 selected");
    expect(selectionSummary(["Nigeria", "Ghana"], 252)).toBe("2 selected");
    expect(selectionSummary(selectAll(all), 252)).toBe("All 252 selected");
  });
  it("the note on Select all says it reaches the same people as Everyone", () => {
    expect(SELECT_ALL_NOTE).toBe("This selects every country, No country set and Other, which reaches the same people as the Everyone audience.");
  });
});

describe("the form", () => {
  const html = renderToStaticMarkup(<ComposeForm action={noop} promotionsOn emailOn />);
  const part = renderToStaticMarkup(<CountryMultiSelect />);

  it("posts one checkbox per entry under one name, none ticked to begin with", () => {
    const boxes = [...part.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((m) => m[0]);
    expect(boxes).toHaveLength(252);
    for (const b of boxes) {
      expect(b).toContain('name="segmentCountries"');
      expect(b).not.toMatch(/\bchecked\b/);
    }
    const values = boxes.map((b) => decode(/value="([^"]*)"/.exec(b)![1]));
    expect(values).toEqual([...MESSAGE_COUNTRY_ENTRIES]);
    expect(html).not.toMatch(/name="segmentCountry"/);
  });
  it("has a search box, a button labelled exactly 'Select all', a Clear button, and the note", () => {
    expect(part).toMatch(/<input[^>]*type="search"/);
    expect(part).toMatch(/<button[^>]*type="button"[^>]*>Select all<\/button>/);
    expect(part).toMatch(/<button[^>]*type="button"[^>]*>Clear<\/button>/);
    expect(decode(part)).toContain(SELECT_ALL_NOTE);
    expect(part).not.toContain("Select all listed countries");
  });
  it("lists the two extras last, after a divider, and the form uses the component", () => {
    const last = decode(part).lastIndexOf(NO_COUNTRY_SET);
    expect(last).toBeGreaterThan(decode(part).lastIndexOf("Zimbabwe"));
    expect(html).toContain('name="segmentCountries"');
    expect(decode(html)).toContain("People in the countries you choose");
  });
});

describe("compose validation", () => {
  it("accepts lists of listed names, including both extras", () => {
    for (const countries of [["Nigeria"], ["Nigeria", "Ghana"], [NO_COUNTRY_SET], [OTHER_COUNTRY], [...MESSAGE_COUNTRY_ENTRIES]]) {
      expect(() => validateCompose({ ...BASE, segmentParams: { countries } }), countries.length + " entries").not.toThrow();
    }
  });
  it.each([
    ["no list", {}],
    ["an empty list", { countries: [] }],
    ["a name that is not on the list", { countries: ["Atlantis"] }],
    ["a different spelling", { countries: ["nigeria"] }],
    ["an empty string", { countries: [""] }],
    ["a name twice", { countries: ["Nigeria", "Nigeria"] }],
    ["the old single key", { country: "Nigeria" }],
    ["the old key beside a list", { country: "Nigeria", countries: ["Nigeria"] }],
  ])("refuses %s", (_label, segmentParams) => {
    expect(() => validateCompose({ ...BASE, segmentParams: segmentParams as ComposeInput["segmentParams"] })).toThrow(MessagingError);
  });
  it("a list belongs to the countries audience and no other", () => {
    for (const segmentKey of ["everyone", "seekers", "employers", "verified_employers", "self_test"] as const) {
      expect(() => validateCompose({ ...BASE, segmentKey, segmentParams: { countries: ["Ghana"] } }), segmentKey).toThrow(MessagingError);
    }
  });
});

describe("the Server Action", () => {
  beforeEach(() => {
    h.composed = [];
    const world = makeWorld();
    h.service = createMessagingService({ rpcs: world.rpcs, reads: world.reads, flags: world.flagReader });
  });
  const fields = (extra: Record<string, string | string[]>) => form({ kind: "service_announcement", title: "t", body: "b", channels: ["inapp"], ...extra });

  it("passes the chosen countries through, in the order posted, and stores them", async () => {
    await expect(composeAction(IDLE, fields({ segmentKey: "country", segmentCountries: ["Ghana", "Nigeria", NO_COUNTRY_SET] }))).rejects.toThrow(/NEXT_REDIRECT/);
    expect((h.composed[0] as ComposeInput).segmentParams).toEqual({ countries: ["Ghana", "Nigeria", NO_COUNTRY_SET] });
  });
  it("every other audience ignores a posted list", async () => {
    await expect(composeAction(IDLE, fields({ segmentKey: "everyone", segmentCountries: ["Ghana"] }))).rejects.toThrow(/NEXT_REDIRECT/);
    expect((h.composed[0] as ComposeInput).segmentParams).toEqual({});
  });
  it("refuses a posted value that is not on the list, and an empty choice, before the database", async () => {
    for (const countries of [["Atlantis"], ["Nigeria", "nigeria"], [] as string[]]) {
      const r = await composeAction(IDLE, fields({ segmentKey: "country", ...(countries.length ? { segmentCountries: countries } : {}) }));
      expect(r.status, JSON.stringify(countries)).toBe("error");
      expect(r.message).toMatch(/countr/i);
    }
  });
  it("the old free-text field is no longer read", async () => {
    const r = await composeAction(IDLE, fields({ segmentKey: "country", segmentCountry: "Nigeria" }));
    expect(r.status).toBe("error");
  });
});
