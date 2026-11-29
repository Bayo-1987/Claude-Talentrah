/**
 * The four recurring opt-out emails (the weekly digest, the win-back email, the proactive match alert, the scholarship deadline alert) carry the company's postal address in their footer, above the
 * unsubscribe link, in the html and the text, exactly once: the same constant and the same order as the admin and promotional mail (tests/email/footer-address.test.tsx).
 *
 * Transactional mail has no such footer and stays as it was: receipts, renewals, password and sign-in mail, deletion and export notices, interview, mentorship, employer and applicant notices. The
 * last test pins that none of their templates reads the constant.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { absoluteUrl } from "@/lib/seo/site";
import { COMPANY_ADDRESS_LINE } from "@/lib/email/company";
import { buildDigestEmail } from "@/lib/digest/template";
import { buildWinbackEmail } from "@/lib/notifications/win-back/template";
import { buildProactiveAlertEmail } from "@/lib/notifications/proactive-match-alert/template";
import { buildScholarshipDeadlineEmail } from "@/lib/scholarship-deadline-alerts/template";

const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&rsquo;/g, "’").replace(/\s+/g, " ");
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

const posting = { jobId: "j1", title: "Backend Engineer", companyName: "Zaria Digital", location: "Lagos, Nigeria", score: 88 };
const EMAILS = {
  digest: { ...buildDigestEmail({ firstName: "Ada", jobs: [posting], unsubscribeToken: "tok-d" }), unsub: absoluteUrl("/unsubscribe?token=tok-d") },
  "win-back": { ...buildWinbackEmail({ firstName: "Ada", content: { totalCount: 2, examples: [posting] }, unsubscribeToken: "tok-w" }), unsub: absoluteUrl("/unsubscribe?token=tok-w&pref=win_back_email") },
  "proactive alert": {
    ...buildProactiveAlertEmail({ firstName: "Ada", job: { ...posting, score: 92, explanation: { matchedSkills: ["sql", "python", "aws", "docker", "kubernetes"], missingSkills: [], seniorityAlignment: "unknown" } } as never, unsubscribeToken: "tok-p" }),
    unsub: absoluteUrl("/unsubscribe?token=tok-p&pref=proactive_match_alert"),
  },
  "scholarship alert": {
    ...buildScholarshipDeadlineEmail({
      firstName: "Ada",
      candidate: { saveId: "s1", userId: "u1", status: "saved", deadlineReminderSentAt: null, scholarshipId: "sc1", programName: "Example Fellowship", provider: "Example Foundation", applicationDeadline: "2026-11-23", closeTime: null, closeTz: null, deadlineVerifiedAt: "2026-11-01T00:00:00Z", officialUrl: "https://example.test/apply", moderationStatus: "verified" } as never,
      unsubscribeToken: "tok-s",
    }),
    unsub: absoluteUrl("/unsubscribe?token=tok-s&pref=scholarship_deadline_alert"),
  },
} as const;

describe.each(Object.entries(EMAILS))("%s", (_name, email) => {
  it("carries the address in the text exactly once, above the unsubscribe link", () => {
    expect(count(email.text, COMPANY_ADDRESS_LINE)).toBe(1);
    expect(email.text.indexOf(COMPANY_ADDRESS_LINE)).toBeLessThan(email.text.indexOf(email.unsub));
  });
  it("carries the address in the html footer exactly once, above the unsubscribe link", () => {
    expect(count(plain(email.html), COMPANY_ADDRESS_LINE)).toBe(1);
    expect(email.html.indexOf(COMPANY_ADDRESS_LINE)).toBeLessThan(email.html.indexOf(">Unsubscribe</a>"));
  });
  it("still links the confirm page, never the one-click endpoint", () => {
    expect(email.text).toContain(email.unsub);
    expect(email.text).not.toContain("/api/unsubscribe");
  });
});

describe("transactional mail is unchanged", () => {
  const TRANSACTIONAL = [
    "src/lib/billing/receipt-email.ts",
    "src/lib/billing/renewals.ts",
    "src/lib/account-deletion/email.ts",
    "src/lib/data-export/email.ts",
    "src/lib/interviews/emails.ts",
    "src/lib/jobs/expiry-reminders/template.ts",
    "src/lib/employer/new-applicants/emails.ts",
    "src/lib/employer/applicant-messages/relay-email.ts",
    "src/lib/notifications/referral-reward/template.ts",
    "src/lib/notifications/hired-moment/template.ts",
    "src/lib/auto-apply-digest/template.ts",
  ];
  it.each(TRANSACTIONAL)("%s does not carry the address", (file) => {
    expect(readFileSync(join(process.cwd(), file), "utf8")).not.toMatch(/COMPANY_ADDRESS_LINE|Sky Memorial/);
  });
});
