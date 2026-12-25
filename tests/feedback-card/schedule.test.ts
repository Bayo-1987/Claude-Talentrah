/**
 * FEEDBACK-CARD-3: when the card may open itself. From the first visit, until the person acts: "Not now" rests 14 days; closing it (✕ or Escape) or answering rests 30.
 * Being shown is not a rest. A rest never gets shorter. Every key carries the user id, so two people on one browser never inherit each other's state. Storage that cannot
 * be written means it never opens by itself.
 */
import { describe, expect, it } from "vitest";
import { CAP_DAYS, SNOOZE_DAYS, canAutoOpen, canRemember, forgetRetiredNotes, markAnswered, markClosed, snooze, storageKey, type CardStorage } from "@/lib/feedback-card/schedule";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2027, 0, 10, 12).getTime();

function memory(): CardStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}
const fail = () => {
  throw new Error("blocked");
};
const broken: CardStorage = { getItem: fail, setItem: fail };
const readOnly: CardStorage = { getItem: () => null, setItem: fail };
const next = (s: ReturnType<typeof memory>, user = "u1") => Number(s.data.get(storageKey(user, "next-at")) ?? 0);

describe("the numbers the owner decided", () => {
  it("30 days after a close or an answer, 14 after 'Not now'", () => {
    expect([CAP_DAYS, SNOOZE_DAYS]).toEqual([30, 14]);
  });
});

describe("opening", () => {
  it("nothing stored: it may open, on the first visit", () => {
    expect(canAutoOpen(memory(), "u1", NOW)).toBe(true);
  });

  it("checking that storage can be written rests nothing: it only records that the card may appear from now", () => {
    const s = memory();
    expect(canRemember(s, "u1", NOW)).toBe(true);
    expect(next(s)).toBe(NOW);
    expect(canAutoOpen(s, "u1", NOW)).toBe(true);
    expect([...s.data.keys()]).toEqual([storageKey("u1", "next-at")]);
  });

  it.each([
    ["missing", null],
    ["throwing", broken],
    ["readable but not writable", readOnly],
  ] as const)("%s storage: it cannot be remembered, and nothing throws", (_n, s) => {
    expect(canRemember(s, "u1", NOW)).toBe(false);
    expect(() => {
      snooze(s, "u1", NOW);
      markClosed(s, "u1", NOW);
      markAnswered(s, "u1", NOW);
      forgetRetiredNotes(s, "u1");
    }).not.toThrow();
  });

  it.each([null, broken])("storage that cannot be read may not open", (s) => {
    expect(canAutoOpen(s, "u1", NOW)).toBe(false);
  });

  it("a stored value that is not a number is no rest", () => {
    const s = memory();
    s.data.set(storageKey("u1", "next-at"), "{not json");
    expect(canAutoOpen(s, "u1", NOW)).toBe(true);
  });
});

describe("rests", () => {
  it.each([
    ["Not now", snooze, 14],
    ["closing it", markClosed, 30],
    ["an answer", markAnswered, 30],
  ] as const)("%s rests %s days", (_n, act, days) => {
    const s = memory();
    act(s, "u1", NOW);
    expect(canAutoOpen(s, "u1", NOW + days * DAY - 1)).toBe(false);
    expect(canAutoOpen(s, "u1", NOW + days * DAY)).toBe(true);
  });

  it("a rest never gets shorter: 'Not now' during a 30-day rest leaves the 30 days", () => {
    const s = memory();
    markClosed(s, "u1", NOW);
    snooze(s, "u1", NOW + DAY);
    expect(next(s)).toBe(NOW + 30 * DAY);
  });

  it("and it does get longer", () => {
    const s = memory();
    snooze(s, "u1", NOW);
    markClosed(s, "u1", NOW);
    expect(next(s)).toBe(NOW + 30 * DAY);
  });
});

describe("two users in one browser", () => {
  it("every key carries the user id, and neither inherits the other's rest", () => {
    const s = memory();
    markClosed(s, "user-a", NOW);
    expect(canAutoOpen(s, "user-b", NOW)).toBe(true);
    expect([...s.data.keys()].every((k) => k.includes("user-a"))).toBe(true);
  });
});

describe("notes the retired triggers left behind", () => {
  it("removes this person's visit-days and applied notes and nothing else", () => {
    const s = memory();
    for (const k of ["talentrah:feedback-card:u1:visit-days", "talentrah:feedback-card:u1:applied", "talentrah:feedback-card:u2:visit-days", "talentrah.farahLauncher"]) s.data.set(k, "x");
    markClosed(s, "u1", NOW);
    forgetRetiredNotes(s, "u1");
    expect([...s.data.keys()].sort()).toEqual(["talentrah.farahLauncher", storageKey("u1", "next-at"), "talentrah:feedback-card:u2:visit-days"].sort());
  });

  it("storage without removeItem is left alone", () => {
    expect(() => forgetRetiredNotes({ getItem: () => null, setItem: () => {} }, "u1")).not.toThrow();
  });
});
