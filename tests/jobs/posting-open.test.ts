/**
 * EXPIRED-AT-READ: a job past its closing date is treated as closed at once, without waiting for the sweep that really closes it. This is the one rule every screen and action uses:
 * open means status 'open' AND (no date OR the date is still in the future). The exact instant of the date is already closed. Draft keeps what it did before. Nothing is written at read time.
 */
import { describe, expect, it } from "vitest";
import { acceptsApplications } from "@/lib/jobs/posting-status-message";
import { effectiveStatus, isOpen, isPastClosingDate, OPEN_UNEXPIRED_FILTER } from "@/lib/jobs/posting-open";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const DATES: Array<[string, string | null, boolean]> = [
  ["no date", null, false],
  ["a day past", at(-86_400_000), true],
  ["one millisecond past", at(-1), true],
  ["exactly now", at(0), true],
  ["one millisecond ahead", at(1), false],
  ["a day ahead", at(86_400_000), false],
];

describe.each(DATES)("a posting with %s", (_name, expires_at, past) => {
  it("is past its closing date, or not", () => {
    expect(isPastClosingDate(expires_at, NOW)).toBe(past);
  });
  it("open: closed once past, else open and accepting", () => {
    expect(effectiveStatus({ status: "open", expires_at }, NOW)).toBe(past ? "closed" : "open");
    expect(isOpen({ status: "open", expires_at }, NOW)).toBe(!past);
    expect(acceptsApplications({ status: "open", expires_at }, NOW)).toBe(!past);
  });
  it("draft, closed and removed are what they were, whatever the date says", () => {
    for (const status of ["draft", "closed", "removed"] as const) {
      expect(effectiveStatus({ status, expires_at }, NOW), status).toBe(status);
      expect(isOpen({ status, expires_at }, NOW), status).toBe(false);
    }
    expect(acceptsApplications({ status: "draft", expires_at }, NOW)).toBe(true);
    expect(acceptsApplications({ status: "closed", expires_at }, NOW)).toBe(false);
    expect(acceptsApplications({ status: "removed", expires_at }, NOW)).toBe(false);
  });
});

it("reads the database's own timestamp form, and a date it cannot read closes nothing", () => {
  expect(isPastClosingDate("2026-12-28T11:59:59.999999+00:00", NOW)).toBe(true);
  expect(isPastClosingDate("2026-12-28T12:00:01+00:00", NOW)).toBe(false);
  expect(isPastClosingDate("not a date", NOW)).toBe(false);
});

it("a row without the column cannot be asked: the type requires expires_at, so a read that forgot it does not compile", () => {
  // @ts-expect-error expires_at is required
  expect(isOpen({ status: "open" }, NOW)).toBe(true);
});

it("the query form of the same rule, for .or() after .eq(\"status\",\"open\"): no date, or later than the database's own now", () => {
  expect(OPEN_UNEXPIRED_FILTER).toBe("expires_at.is.null,expires_at.gt.now");
});
