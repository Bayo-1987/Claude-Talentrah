/** FEEDBACK-WIDGET-1: the card never shows on auth, payment, form, settings, admin or marketing pages. FEEDBACK-CARD-3: a job's own page is allowed. */
import { describe, expect, it } from "vitest";
import { feedbackCardAllowedFor, isJobDetailPath, routeForStorage } from "@/lib/feedback-card/routes";

const DENIED = [
  // never mounted anyway; held here too
  "/", "/about", "/contact", "/login", "/signup", "/signup/check-email", "/forgot-password", "/forgot-password/check-email", "/reset-password",
  "/admin", "/admin/ratings", "/admin/people/signups", "/onboarding", "/welcome/country", "/dashboard", "/legal/privacy", "/legal/terms",
  "/unsubscribe", "/extend-posting/abc",
  // inside a signed-in shell
  "/billing", "/billing/callback", "/settings", "/settings/notifications", "/settings/account-deletion", "/settings/delete-account/confirm", "/feedback",
  "/mentorship/book/callback", "/employer/campaigns/topup-callback", "/employer/talent-directory/callback",
  // form pages
  "/resume-builder/new", "/resume-builder/edit", "/tailor", "/mentorship/apply", "/talent-directory/verify", "/interviews/offer-1",
  "/employer/onboarding", "/employer/claim", "/employer/profile", "/employer/jobs/new", "/employer/campaigns/new",
  "/employer/jobs/j1/edit", "/employer/jobs/j1/delete", "/employer/jobs/j1/applicants/a1/message", "/employer/jobs/j1/applicants/a1/schedule",
];

const ALLOWED = [
  "/jobs", "/jobs/remote", "/jobs/remote/nigeria", "/jobs/in/lagos", "/tracker", "/tracker/a1/sent", "/resume-builder", "/refer", "/mentorship",
  "/mentorship/sessions", "/scholarships", "/auto-apply", "/employer/jobs", "/employer/jobs/j1/applicants", "/employer/analytics",
  "/employer/campaigns", "/employer/talent-directory",
  // a job's own page (FEEDBACK-CARD-3)
  "/jobs/8d1f6a52-0000-0000-0000-000000000001", "/jobs/abc",
];

describe("the deny list", () => {
  it.each(DENIED)("%s: not shown", (path) => {
    expect(feedbackCardAllowedFor(path)).toBe(false);
  });

  it.each(ALLOWED)("%s: shown", (path) => {
    expect(feedbackCardAllowedFor(path)).toBe(true);
  });

  it.each(["/billing/", "/settings?tab=x", "/billing/%63allback", "/tailor/"])("%s: the router's own spellings are still denied", (path) => {
    expect(feedbackCardAllowedFor(path)).toBe(false);
  });

  it.each([null, undefined, ""])("an unknown path (%s) is not shown: a card that cannot tell where it is stays away", (path) => {
    expect(feedbackCardAllowedFor(path as never)).toBe(false);
  });
});

describe("which page is a job's own page", () => {
  it.each(["/jobs/abc", "/jobs/8d1f6a52-0000-0000-0000-000000000001/", "/jobs/abc?from=feed", "/jobs/remoteness", "/jobs/inbox"])("%s is", (path) => {
    expect(isJobDetailPath(path)).toBe(true);
  });

  it.each(["/jobs", "/jobs/", "/jobs?tab=external", "/jobs/remote", "/jobs/remote/nigeria", "/jobs/in", "/jobs/in/lagos", "/jobs/%72emote", "/employer/jobs/j1", "/tracker", null])("%s is not", (path) => {
    expect(isJobDetailPath(path)).toBe(false);
  });
});

describe("the page recorded with an answer", () => {
  it("drops query and fragment and replaces record ids, so no id of a person's record is stored", () => {
    expect(routeForStorage("/employer/jobs/8d1f6a52-1234-4abc-9def-000000000001/applicants/9d1f6a52-1234-4abc-9def-000000000002/resume?x=1#y")).toBe(
      "/employer/jobs/[id]/applicants/[id]/resume",
    );
    expect(routeForStorage("/jobs/in/lagos")).toBe("/jobs/in/lagos");
  });

  it("anything that is not a local path is stored as '/'", () => {
    for (const bad of ["https://evil.example/x", "//evil.example/x", "jobs", ""]) expect(routeForStorage(bad)).toBe("/");
  });

  it("is never longer than 200 characters", () => {
    expect(routeForStorage(`/${"a".repeat(500)}`).length).toBe(200);
  });
});
