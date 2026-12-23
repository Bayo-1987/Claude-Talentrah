/**
 * FEEDBACK-WIDGET-1: when the card may open itself. Third distinct visit day; after it shows, not again for 30 days; "Not now" lets it come back after 14.
 * Every key carries the user id, so two people on one browser never inherit each other's state. Storage that throws must never break a page or nag.
 */
import { describe, expect, it } from "vitest";
import { CAP_DAYS, SNOOZE_DAYS, VISIT_DAYS_NEEDED, canAutoOpen, markAnswered, markShown, recordVisit, snooze, visitDaysReached, type CardStorage } from "@/lib/feedback-card/schedule";

const DAY = 24 * 60 * 60 * 1000;
const at = (day: number, hour = 12) => new Date(2027, 0, day, hour);

function memory(): CardStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const broken: CardStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("the numbers the owner decided", () => {
  it("third visit day, 30-day cap, 14-day snooze", () => {
    expect([VISIT_DAYS_NEEDED, CAP_DAYS, SNOOZE_DAYS]).toEqual([3, 30, 14]);
  });
});

describe("visit days", () => {
  it("counts distinct days: the third one reaches the trigger, repeats of a day do not", () => {
    const s = memory();
    recordVisit(s, "u1", at(1, 9));
    recordVisit(s, "u1", at(1, 23));
    recordVisit(s, "u1", at(2));
    recordVisit(s, "u1", at(2));
    expect(visitDaysReached(s, "u1")).toBe(false);
    recordVisit(s, "u1", at(9));
    expect(visitDaysReached(s, "u1")).toBe(true);
  });

  it("stays reached after many more days and does not grow without bound", () => {
    const s = memory();
    for (let d = 1; d <= 20; d += 1) recordVisit(s, "u1", at(d));
    expect(visitDaysReached(s, "u1")).toBe(true);
    for (const v of s.data.values()) expect(v.length).toBeLessThan(80);
  });

  it("a stored value that is not a list is treated as no days", () => {
    const s = memory();
    recordVisit(s, "u1", at(1));
    for (const k of s.data.keys()) s.data.set(k, "{not json");
    expect(visitDaysReached(s, "u1")).toBe(false);
    expect(() => recordVisit(s, "u1", at(2))).not.toThrow();
  });
});

describe("cap and snooze", () => {
  const now = at(10).getTime();

  it("nothing stored: it may open", () => {
    expect(canAutoOpen(memory(), "u1", now)).toBe(true);
  });

  it("once shown, not again for 30 days", () => {
    const s = memory();
    markShown(s, "u1", now);
    expect(canAutoOpen(s, "u1", now + 29 * DAY)).toBe(false);
    expect(canAutoOpen(s, "u1", now + 30 * DAY)).toBe(true);
  });

  it("'Not now' brings it back after 14 days", () => {
    const s = memory();
    markShown(s, "u1", now);
    snooze(s, "u1", now);
    expect(canAutoOpen(s, "u1", now + 13 * DAY)).toBe(false);
    expect(canAutoOpen(s, "u1", now + 14 * DAY)).toBe(true);
  });

  it("an answer holds it back for 30 days", () => {
    const s = memory();
    markAnswered(s, "u1", now);
    expect(canAutoOpen(s, "u1", now + 29 * DAY)).toBe(false);
    expect(canAutoOpen(s, "u1", now + 30 * DAY)).toBe(true);
  });
});

describe("two users in one browser", () => {
  it("every key carries the user id, and neither inherits the other's days, cap or snooze", () => {
    const s = memory();
    const now = at(10).getTime();
    for (let d = 1; d <= 3; d += 1) recordVisit(s, "user-a", at(d));
    markShown(s, "user-a", now);
    snooze(s, "user-a", now);
    expect(visitDaysReached(s, "user-b")).toBe(false);
    expect(canAutoOpen(s, "user-b", now)).toBe(true);
    expect([...s.data.keys()].every((k) => k.includes("user-a"))).toBe(true);
  });
});

describe("storage that is missing or throws", () => {
  it.each([["null", null], ["throwing", broken]] as const)("%s: never throws and never opens by itself", (_n, s) => {
    expect(() => {
      recordVisit(s, "u1", at(1));
      markShown(s, "u1", 1);
      snooze(s, "u1", 1);
      markAnswered(s, "u1", 1);
    }).not.toThrow();
    expect(canAutoOpen(s, "u1", at(1).getTime())).toBe(false);
    expect(visitDaysReached(s, "u1")).toBe(false);
  });
});
