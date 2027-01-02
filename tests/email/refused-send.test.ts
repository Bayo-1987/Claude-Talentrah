/**
 * `emails.send` resolves with `{ error }` when the provider refuses a message; it does not throw. Each sender that records, counts or
 * releases something after a send has to read it. The database is a recording fake and the mail client is scripted per send, so nothing
 * here reaches a database or a provider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Op = { table: string; action: "select" | "insert" | "update" | "delete" | "rpc"; payload: unknown; filters: Array<[string, unknown[]]> };

const fake = vi.hoisted(() => ({
  ops: [] as unknown[],
  reply: (() => []) as (op: never) => unknown,
  outcomes: [] as string[],
  sends: [] as Array<Record<string, unknown>>,
  push: 0,
}));

vi.mock("@/lib/flags/read", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/flags/read")>()),
  isFeatureEnabled: vi.fn(async () => true),
}));

vi.mock("@/lib/resend/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend/client")>()),
  getResendClient: () => ({
    emails: {
      send: async (payload: Record<string, unknown>) => {
        const outcome = fake.outcomes[fake.sends.length] ?? "ok";
        fake.sends.push(payload);
        if (outcome === "ok") return { data: { id: "mock" }, error: null };
        // The provider's message can quote the recipient, which is why only the name may be logged.
        if (outcome === "throw") throw new Error("the network went away");
        return { data: null, error: { name: outcome, message: `refused for ${String(payload.to)}` } };
      },
    },
  }),
}));

vi.mock("@/lib/supabase/service-role", () => {
  function chain(op: Op) {
    const run = () => {
      fake.ops.push(op);
      return { data: (fake.reply as (o: Op) => unknown)(op), error: null };
    };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "or", "gt", "gte", "lt", "lte", "is", "in", "not", "limit", "order", "contains"]) {
      builder[method] = (...args: unknown[]) => {
        op.filters.push([method, args]);
        return builder;
      };
    }
    for (const action of ["insert", "update", "delete"] as const) {
      builder[action] = (payload: unknown) => {
        op.action = action;
        op.payload = payload;
        return builder;
      };
    }
    const one = async () => {
      const { data, error } = run();
      return { data: Array.isArray(data) ? (data[0] ?? null) : data, error };
    };
    builder.maybeSingle = one;
    builder.single = one;
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject);
    return builder;
  }
  return {
    createServiceRoleClient: () => ({
      from: (table: string) => chain({ table, action: "select", payload: undefined, filters: [] }),
      rpc: (name: string, args: unknown) => chain({ table: name, action: "rpc", payload: args, filters: [] }),
    }),
  };
});

vi.mock("@/lib/notifications/new-applicant/push-gates", () => ({
  realPushGateDeps: () => ({}),
  pushIfAllowed: async () => {
    fake.push += 1;
  },
}));

// The proactive alert's own gates are tested elsewhere. Here every candidate is eligible and the first new posting is the match.
vi.mock("@/lib/notifications/proactive-match-alert/select", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/proactive-match-alert/select")>()),
  candidateIsEligible: () => true,
  pickBestJobForCandidate: (jobs: unknown[]) => jobs[0],
}));
vi.mock("@/lib/matching/score", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/matching/score")>()),
  computeMatchScore: () => ({ score: 92, explanation: { matchedSkills: ["sql"], missingSkills: [], seniorityAlignment: "unknown" } }),
}));
vi.mock("@/lib/matching/resume-skills", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/matching/resume-skills")>()),
  prepareResumeSkills: () => ({}),
}));

import { sendScholarshipDeadlineAlerts } from "@/lib/scholarship-deadline-alerts/send";
import { sendJobMatchDigest } from "@/lib/digest/send";
import { sendAutoApplyDigest } from "@/lib/auto-apply-digest/send";
import { sendWinbackEmails } from "@/lib/notifications/win-back/send";
import { sendVerificationReminders } from "@/lib/employer-verification-reminders/send";
import { runPassRenewalJob } from "@/lib/billing/renewals";
import { sendExpiryReminders } from "@/lib/jobs/expiry-reminders/send";
import { sendProactiveMatchAlerts } from "@/lib/notifications/proactive-match-alert/send";
import { runReferralRewardNotifications } from "@/lib/notifications/referral-reward/run";
import { runMentorshipSessionReminders } from "@/lib/mentorship/notifications";
import { runTalentDirectoryContactResponse } from "@/lib/talent-directory/contact-runner";
import { sendRefusal } from "@/lib/email/send-refusal";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
const address = (who: string) => `${who}${"@"}example.test`;
const THREE = ["u1", "u2", "u3"];

const ops = () => fake.ops as Op[];
const opsOn = (table: string, action: Op["action"]) => ops().filter((o) => o.table === table && o.action === action);
const filterValue = (op: Op, method: string, column: string) => op.filters.find(([m, a]) => m === method && a[0] === column)?.[1][1];
const idsWritten = (table: string, action: Op["action"], column = "id") => opsOn(table, action).map((o) => filterValue(o, "eq", column));
const replyWith = (handler: (op: Op) => unknown) => {
  fake.reply = handler as (op: never) => unknown;
};

let logged: string[] = [];

beforeEach(() => {
  fake.ops.length = 0;
  fake.sends.length = 0;
  fake.outcomes = [];
  fake.push = 0;
  logged = [];
  for (const level of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  // The renewal job works from the real clock's date; everything else takes NOW as an argument.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const profile = (id: string) => ({ email: address(id), first_name: "Ada" });
const posting = (id: string) => ({
  score: 90,
  explanation: { matchedSkills: ["sql", "python", "aws", "docker", "git"], missingSkills: [], seniorityAlignment: "unknown" },
  job_posting_id: id,
  job_postings: { id, title: `Role ${id}`, company_name: "Co", location: "Lagos", posted_at: days(-2), organization_id: null, unlisted_at: null },
});

interface Stamping {
  name: string;
  seed(): void;
  run(): Promise<{ sent: number; failed: number }>;
  /** The people (or rows) the sender marked as done, in order. */
  stamped(): unknown[];
}

const SENDERS: Stamping[] = [
  {
    name: "scholarship deadline reminder",
    seed: () =>
      replyWith((op) => {
        if (op.table === "scholarship_saves" && op.action === "select")
          return THREE.map((id) => ({
            id,
            user_id: id,
            status: "saved",
            deadline_reminder_sent_at: null,
            scholarship_id: "sc",
            scholarships: { id: "sc", program_name: "Fellowship", provider: "Provider", application_deadline: days(2).slice(0, 10), close_time: null, close_tz: null, deadline_verified_at: days(-1), official_url: "https://example.test/apply", moderation_status: "verified" },
            profiles: profile(id),
          }));
        if (op.table === "email_preferences") return THREE.map((id) => ({ user_id: id, unsubscribe_token: `tok-${id}`, scholarship_deadline_alert: true }));
        return [];
      }),
    run: () => sendScholarshipDeadlineAlerts(NOW),
    stamped: () => idsWritten("scholarship_saves", "update"),
  },
  {
    name: "weekly match digest",
    seed: () =>
      replyWith((op) => {
        if (op.table === "email_preferences" && op.action === "select") return THREE.map((id) => ({ user_id: id, unsubscribe_token: `tok-${id}`, digest_last_sent_at: null, profiles: profile(id) }));
        if (op.table === "match_scores") return [posting("j1"), posting("j2")];
        return [];
      }),
    run: () => sendJobMatchDigest(NOW),
    stamped: () => idsWritten("email_preferences", "update", "user_id"),
  },
  {
    name: "Auto-Apply digest",
    seed: () =>
      replyWith((op) => {
        if (op.table === "auto_apply_settings") return THREE.map((id) => ({ user_id: id }));
        if (op.table === "email_preferences" && op.action === "select") return THREE.map((id) => ({ user_id: id, auto_apply_digest_last_sent_at: null, profiles: profile(id) }));
        if (op.table === "auto_apply_queue") return [{ status: "submitted", queued_at: days(-1), job_posting_id: "j1", match_score: 90, job_postings: { title: "Role", company_name: "Co" } }];
        return [];
      }),
    run: () => sendAutoApplyDigest(NOW),
    stamped: () => idsWritten("email_preferences", "update", "user_id"),
  },
  {
    name: "win-back",
    seed: () =>
      replyWith((op) => {
        if (op.table === "email_preferences" && op.action === "select")
          return THREE.map((id) => ({ user_id: id, unsubscribe_token: `tok-${id}`, win_back_last_sent_at: null, profiles: { ...profile(id), last_active_at: days(-17) } }));
        if (op.table === "resumes") return THREE.map((id) => ({ user_id: id }));
        if (op.table === "match_scores") return [posting("j1"), posting("j2")];
        return [];
      }),
    run: () => sendWinbackEmails(NOW),
    stamped: () => idsWritten("email_preferences", "update", "user_id"),
  },
  {
    name: "employer verification reminder",
    seed: () =>
      replyWith((op) => {
        if (op.table === "organizations" && op.action === "select")
          return THREE.map((id) => ({ id, name: `Org ${id}`, created_by: id, verification_reminder_48h_sent_at: null, verification_reminder_7d_sent_at: null }));
        if (op.table === "job_postings") return THREE.map((id) => ({ organization_id: id, posted_at: days(-3) }));
        if (op.table === "profiles") return THREE.map((id) => ({ id, ...profile(id) }));
        return [];
      }),
    run: async () => {
      const s = await sendVerificationReminders(NOW);
      return { sent: s.sent48h + s.sent7d, failed: s.failed };
    },
    stamped: () => idsWritten("organizations", "update"),
  },
  {
    name: "Pass renewal reminder",
    seed: () =>
      replyWith((op) => {
        const reminders = op.filters.some(([m, a]) => m === "is" && a[0] === "renewal_reminder_sent_at");
        if (op.table === "user_passes" && op.action === "select" && reminders)
          return THREE.map((id) => ({ id, next_renewal_date: days(2).slice(0, 10), profiles: profile(id), passes: { name: "30-Day Pass", price_ngn: 13500 } }));
        return [];
      }),
    run: async () => {
      const s = await runPassRenewalJob();
      return { sent: s.remindersSent, failed: s.errors.length };
    },
    stamped: () => idsWritten("user_passes", "update"),
  },
];

describe.each(SENDERS)("$name", (sender) => {
  beforeEach(() => sender.seed());

  it("stamps and counts every accepted send", async () => {
    const summary = await sender.run();
    expect(fake.sends).toHaveLength(3);
    expect(sender.stamped()).toEqual(THREE);
    expect(summary).toMatchObject({ sent: 3, failed: 0 });
  });

  it("does not stamp a refused send, counts it as failed and carries on", async () => {
    fake.outcomes = ["ok", "validation_error"];
    const summary = await sender.run();
    expect(fake.sends).toHaveLength(3);
    expect(sender.stamped()).toEqual(["u1", "u3"]);
    expect(summary).toMatchObject({ sent: 2, failed: 1 });
  });

  it("logs the error's name and never the address", async () => {
    fake.outcomes = ["ok", "validation_error"];
    await sender.run();
    expect(logged.join("\n")).toContain("validation_error");
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it.each(["daily_quota_exceeded", "monthly_quota_exceeded"])("stops at %s and leaves the rest unstamped", async (name) => {
    fake.outcomes = ["ok", name];
    const summary = await sender.run();
    expect(fake.sends).toHaveLength(2);
    expect(sender.stamped()).toEqual(["u1"]);
    expect(summary).toMatchObject({ sent: 1, failed: 1 });
    expect(logged.join("\n")).toContain(name);
  });

  it("carries on after a rate limit, which is not a quota", async () => {
    fake.outcomes = ["ok", "rate_limit_exceeded"];
    await sender.run();
    expect(fake.sends).toHaveLength(3);
    expect(sender.stamped()).toEqual(["u1", "u3"]);
  });

  it("does not stamp a send that threw, and carries on", async () => {
    fake.outcomes = ["ok", "throw"];
    const summary = await sender.run();
    expect(fake.sends).toHaveLength(3);
    expect(sender.stamped()).toEqual(["u1", "u3"]);
    expect(summary).toMatchObject({ sent: 2, failed: 1 });
  });
});

describe("Pass renewal job", () => {
  it("still runs the charge stage after the reminders stop on a quota", async () => {
    SENDERS.find((s) => s.name === "Pass renewal reminder")!.seed();
    fake.outcomes = ["daily_quota_exceeded"];
    await runPassRenewalJob();
    expect(opsOn("user_passes", "select")).toHaveLength(2);
  });
});

describe("job expiry reminder (claim written before the send)", () => {
  const owners = { o1: ["a"], o2: ["b"], o3: ["c"] } as Record<string, string[]>;
  function seed(members: Record<string, string[]> = owners) {
    replyWith((op) => {
      if (op.table === "due_job_expiry_reminders") return Object.keys(members).map((org) => ({ job_posting_id: `p-${org}`, organization_id: org, title: "Role" }));
      if (op.table === "organization_members") return members[String(filterValue(op, "eq", "organization_id"))].map((user_id) => ({ user_id }));
      if (op.table === "profiles") return (filterValue(op, "in", "id") as string[]).map((id) => ({ id, ...profile(id), deletion_requested_at: null }));
      if (op.table === "claim_job_expiry_reminder") return [{ closes_at: days(2) }];
      return [];
    });
  }
  const claims = () => opsOn("claim_job_expiry_reminder", "rpc").map((o) => o.payload as { p_job_posting_id: string; p_token_hash: string });
  const postingFor = (hash: unknown) => claims().find((c) => c.p_token_hash === hash)?.p_job_posting_id;
  const stampedPostings = () => idsWritten("job_expiry_reminders", "update", "token_hash").map(postingFor);
  const releasedPostings = () => idsWritten("job_expiry_reminders", "delete", "token_hash").map(postingFor);

  it("stamps each accepted reminder and releases nothing", async () => {
    seed();
    expect(await sendExpiryReminders(NOW)).toMatchObject({ sent: 3, failed: 0 });
    expect(stampedPostings()).toEqual(["p-o1", "p-o2", "p-o3"]);
    expect(releasedPostings()).toEqual([]);
  });

  it("releases the claim of a refused reminder so the next run retries it", async () => {
    seed();
    fake.outcomes = ["ok", "validation_error"];
    expect(await sendExpiryReminders(NOW)).toMatchObject({ sent: 2, failed: 1 });
    expect(stampedPostings()).toEqual(["p-o1", "p-o3"]);
    expect(releasedPostings()).toEqual(["p-o2"]);
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it("stops at a quota, releasing the current claim and claiming no more", async () => {
    seed();
    fake.outcomes = ["ok", "daily_quota_exceeded"];
    expect(await sendExpiryReminders(NOW)).toMatchObject({ sent: 1, failed: 1 });
    expect(claims().map((c) => c.p_job_posting_id)).toEqual(["p-o1", "p-o2"]);
    expect(releasedPostings()).toEqual(["p-o2"]);
  });

  it.each(["validation_error", "throw"])("keeps the claim when one owner already has the link and the other send is %s", async (outcome) => {
    seed({ o1: ["a", "b"] });
    fake.outcomes = ["ok", outcome];
    expect(await sendExpiryReminders(NOW)).toMatchObject({ sent: 1, failed: 0 });
    expect(stampedPostings()).toEqual(["p-o1"]);
    expect(releasedPostings()).toEqual([]);
  });

  it("releases the claim when every owner is refused", async () => {
    seed({ o1: ["a", "b"] });
    fake.outcomes = ["validation_error", "validation_error"];
    expect(await sendExpiryReminders(NOW)).toMatchObject({ sent: 0, failed: 1 });
    expect(releasedPostings()).toEqual(["p-o1"]);
  });
});

describe("proactive match alert (claim and in-app notice written before the send)", () => {
  function seed() {
    replyWith((op) => {
      if (op.table === "job_postings") return [{ id: "j1", title: "Role", company_name: "Co", location: "Lagos", posted_at: days(0), organization_id: null, unlisted_at: null, structured_jd: { skills: ["sql"] }, seniority: null }];
      if (op.table === "email_preferences") return THREE.map((id) => ({ user_id: id, unsubscribe_token: `tok-${id}`, profiles: { ...profile(id), last_active_at: days(-1) } }));
      if (op.table === "resumes" && op.filters.some(([m, a]) => m === "in" && a[0] === "user_id")) return THREE.map((user_id) => ({ user_id }));
      if (op.table === "resumes") return [{ structured_content: {} }];
      return [];
    });
  }
  const run = () => sendProactiveMatchAlerts(days(-1), NOW);

  it("counts every accepted alert", async () => {
    seed();
    expect(await run()).toMatchObject({ sent: 3, failed: 0 });
    expect(fake.push).toBe(3);
  });

  it("counts a refused email as failed, keeps the claim and still pushes", async () => {
    seed();
    fake.outcomes = ["ok", "validation_error"];
    expect(await run()).toMatchObject({ sent: 2, failed: 1 });
    expect(opsOn("proactive_match_alerts", "delete")).toHaveLength(0);
    expect(fake.push).toBe(3);
  });

  it.each([
    { where: "the first person", outcomes: ["daily_quota_exceeded"], calls: 1, sent: 0 },
    { where: "a later person", outcomes: ["ok", "daily_quota_exceeded"], calls: 2, sent: 1 },
    { where: "the first person, monthly", outcomes: ["monthly_quota_exceeded"], calls: 1, sent: 0 },
  ])("on a quota refusal at $where stops emailing and still alerts everyone else", async ({ outcomes, calls, sent }) => {
    seed();
    fake.outcomes = outcomes;
    expect(await run()).toMatchObject({ consideredCandidates: 3, sent, failed: 3 - sent });
    expect(fake.sends).toHaveLength(calls);
    expect(opsOn("proactive_match_alerts", "insert")).toHaveLength(3);
    expect(opsOn("user_notifications", "insert")).toHaveLength(3);
    expect(fake.push).toBe(3);
    expect(logged.join("\n")).toContain(outcomes.at(-1));
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it("goes on emailing after a refusal that is not a quota", async () => {
    seed();
    fake.outcomes = ["rate_limit_exceeded"];
    expect(await run()).toMatchObject({ sent: 2, failed: 1 });
    expect(fake.sends).toHaveLength(3);
  });

  it("treats a thrown send as before: no push for that person, and the run goes on", async () => {
    seed();
    fake.outcomes = ["ok", "throw"];
    expect(await run()).toMatchObject({ sent: 2, failed: 1 });
    expect(fake.sends).toHaveLength(3);
    expect(fake.push).toBe(2);
  });
});

describe("referral reward notice (stamped and written in-app before the send)", () => {
  function seed() {
    replyWith((op) => {
      if (op.table === "referral_reward_events" && op.action === "select") return THREE.map((id) => ({ id }));
      if (op.table === "referral_reward_events") {
        const id = String(filterValue(op, "eq", "id"));
        return [{ id, referrer_id: id, referred_user_id: null, credits_granted: 5, reason: "signup" }];
      }
      if (op.table === "profiles") return [{ ...profile(String(filterValue(op, "eq", "id"))), referral_code: "CODE" }];
      if (op.table === "email_preferences") return [{ job_match_digest: true }];
      return [];
    });
  }

  it("counts every accepted notice", async () => {
    seed();
    expect(await runReferralRewardNotifications()).toMatchObject({ sent: 3, failed: 0 });
  });

  it.each(["validation_error", "application_error"])("counts a %s refusal as failed and never un-stamps the event", async (outcome) => {
    seed();
    fake.outcomes = ["ok", outcome];
    expect(await runReferralRewardNotifications()).toMatchObject({ sent: 2, failed: 1, ok: true });
    expect(opsOn("referral_reward_events", "update").map((o) => (o.payload as { notified_at: unknown }).notified_at)).not.toContain(null);
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it("carries on after a thrown send", async () => {
    seed();
    fake.outcomes = ["ok", "throw"];
    expect(await runReferralRewardNotifications()).toMatchObject({ considered: 3, ok: true });
    expect(fake.sends).toHaveLength(3);
  });

  it("stops at a quota and leaves the rest of the events unstamped", async () => {
    seed();
    fake.outcomes = ["ok", "monthly_quota_exceeded"];
    expect(await runReferralRewardNotifications()).toMatchObject({ sent: 1, failed: 1 });
    expect(idsWritten("referral_reward_events", "update")).toEqual(["u1", "u2"]);
  });
});

describe("mentorship session reminder (claimed and written in-app before the send)", () => {
  function seed() {
    replyWith((op) => {
      if (op.table === "mentorship_sessions" && op.action === "update") return [{ id: filterValue(op, "eq", "id") }];
      if (op.table === "mentorship_sessions" && op.filters.some(([m, a]) => m === "eq" && a[0] === "id"))
        return [{ id: filterValue(op, "eq", "id"), mentor_id: "m", mentee_id: "n", session_type: "mock_interview", scheduled_start: days(0.5), scheduled_end: days(0.6), meeting_link: "https://example.test/room", status: "confirmed" }];
      if (op.table === "mentorship_sessions") return ["s1", "s2", "s3"].map((id) => ({ id }));
      if (op.table === "profiles") return [{ id: "m", ...profile("m"), last_name: "One" }, { id: "n", ...profile("n"), last_name: "Two" }];
      return [];
    });
  }
  const claimed = () => idsWritten("mentorship_sessions", "update");

  it("counts a session as sent when both emails are accepted", async () => {
    seed();
    expect(await runMentorshipSessionReminders(NOW)).toMatchObject({ sent: 3, failed: 0 });
  });

  it("counts a session as sent when one of the two is accepted", async () => {
    seed();
    fake.outcomes = ["validation_error"];
    expect(await runMentorshipSessionReminders(NOW)).toMatchObject({ sent: 3, failed: 0 });
  });

  it("counts a session whose emails are both refused as failed, and keeps the claim", async () => {
    seed();
    fake.outcomes = ["ok", "ok", "validation_error", "validation_error"];
    expect(await runMentorshipSessionReminders(NOW)).toMatchObject({ sent: 2, failed: 1 });
    expect(claimed()).toEqual(["s1", "s2", "s3"]);
    expect(fake.sends).toHaveLength(6);
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it.each([
    { where: "the first email", outcomes: ["daily_quota_exceeded"], calls: 1, sent: 0 },
    { where: "a later session's first email", outcomes: ["ok", "ok", "daily_quota_exceeded"], calls: 3, sent: 1 },
    { where: "a later session's second email", outcomes: ["ok", "ok", "ok", "daily_quota_exceeded"], calls: 4, sent: 2 },
    { where: "the first email, monthly", outcomes: ["monthly_quota_exceeded"], calls: 1, sent: 0 },
  ])("on a quota refusal at $where stops emailing and still reminds every session in the app", async ({ outcomes, calls, sent }) => {
    seed();
    fake.outcomes = outcomes;
    expect(await runMentorshipSessionReminders(NOW)).toMatchObject({ considered: 3, sent, failed: 3 - sent });
    expect(fake.sends).toHaveLength(calls);
    expect(claimed()).toEqual(["s1", "s2", "s3"]);
    expect(opsOn("user_notifications", "insert")).toHaveLength(6);
    expect(logged.join("\n")).toContain(outcomes.at(-1));
    expect(logged.join("\n")).not.toContain("example.test");
  });

  it("goes on to the second party after a thrown send", async () => {
    seed();
    fake.outcomes = ["throw"];
    expect(await runMentorshipSessionReminders(NOW)).toMatchObject({ sent: 3, failed: 0 });
    expect(fake.sends).toHaveLength(6);
  });
});

describe("talent directory approval email", () => {
  it("logs a refused reveal by name, and the approval still stands", async () => {
    replyWith((op) => {
      if (op.table === "respond_to_talent_directory_contact_request") return true;
      if (op.table === "talent_directory_contact_requests") return [{ organization_id: "o", requested_by: "e" }];
      if (op.table === "profiles") return [{ ...profile(String(filterValue(op, "eq", "id"))), last_name: null }];
      return [];
    });
    fake.outcomes = ["validation_error"];
    expect(await runTalentDirectoryContactResponse("r", "c", true)).toEqual({ status: "success" });
    expect(logged.join("\n")).toContain("validation_error");
    expect(logged.join("\n")).not.toContain("example.test");
  });
});

describe("sendRefusal", () => {
  it("is null for an accepted send, and for a client that returns nothing", () => {
    expect(sendRefusal({ error: null })).toBeNull();
    expect(sendRefusal(undefined)).toBeNull();
  });
  it("marks only the two quota errors as a reason to stop", () => {
    expect(sendRefusal({ error: { name: "daily_quota_exceeded" } })).toEqual({ name: "daily_quota_exceeded", quota: true });
    expect(sendRefusal({ error: { name: "monthly_quota_exceeded" } })).toEqual({ name: "monthly_quota_exceeded", quota: true });
    expect(sendRefusal({ error: { name: "rate_limit_exceeded" } })).toEqual({ name: "rate_limit_exceeded", quota: false });
    expect(sendRefusal({ error: {} })).toEqual({ name: "unknown_error", quota: false });
  });
});

describe("the employer's talent directory page", () => {
  it("does not promise that the contact details email arrived", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync(new URL("../../src/app/employer/talent-directory/[candidateId]/page.tsx", import.meta.url), "utf8");
    expect(page).not.toContain("check your email for their contact details");
    expect(page).toContain("If nothing has arrived, contact us.");
  });
});
