/**
 * FEEDBACK-WIDGET-1: the date an application must be on or after to count as a "first apply". This is the only test that reads the shipped value: the behaviour tests
 * set their own start date by mocking this one constant, so moving it breaks this test and nothing else.
 */
import { describe, expect, it } from "vitest";
import { FIRST_APPLY_START_AT } from "@/lib/feedback-card/start-date";

describe("the first-apply start date", () => {
  it("is 23 December 2026 at 00:00 UTC", () => {
    expect(FIRST_APPLY_START_AT).toBe("2026-12-23T00:00:00.000Z");
  });
});
