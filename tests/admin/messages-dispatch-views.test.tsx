import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AdminMessageRow, StaleClaimRow } from "@/lib/notifications/contract";
import { DeliveryClaimsPanel, StaleClaimsPanel } from "@/components/admin/messages/stale-claims-panel";
import { MessageDetailView, MessagesIndexView, type MessageActions } from "@/components/admin/messages/message-views";
import { emptyOutcomeCounts } from "@/components/admin/messages/outcome-counts";

const noop = vi.fn(async () => ({ status: "idle" as const }));
const actions: MessageActions = { prepare: noop, testSend: noop, submit: noop, approve: noop, cancel: noop, send: noop, continueEmail: noop, resume: noop };
const ON = { sendPathOpen: true, promotionsOn: true, emailOn: true };
const LIMITS = { cap24h: 50, ceilingMonth: 2000, sentLast24h: 12, sentThisMonth: 340 };
const NOW = Date.parse("2026-11-29T12:30:00Z");

const message = (over: Partial<AdminMessageRow> = {}): AdminMessageRow => ({
  id: "00000000-0000-4000-8000-000000000001", kind: "service_announcement", title: "T", body: "B", link_path: "/jobs", channels: ["inapp", "push"], segment_key: "everyone", segment_params: {}, consent_line: null,
  status: "sending", requires_approval: true, audience_count: 10, sent_count: 0, failed_count: 0, skipped_count: 0, kind_confirmed_by_approver: null, created_by: null, created_by_email: "a@example.test",
  approved_by: null, approved_by_email: null, sent_started_at: null, created_at: "2026-11-29T10:00:00Z", ...over,
});
const detail = (m: AdminMessageRow, counts: Record<string, number>) =>
  renderToStaticMarkup(<MessageDetailView message={m} counts={{ inapp: 2, push: 2, email: 0, queuedEmail: 0, ...counts }} outcomes={emptyOutcomeCounts()} limits={LIMITS} switches={ON} events={[]} actions={actions} />);

const row = (over: Partial<StaleClaimRow>): StaleClaimRow => ({ id: "c1", kind: "admin_message", channel: "push", claimed_at: "2026-11-29T12:00:00Z", ...over });

describe("page-continue-shows-for-queued-push-or-inapp", () => {
  it("shows Continue sending for a message with queued push or queued in-app, and not when nothing is queued", () => {
    expect(detail(message(), { queuedPush: 1 })).toContain("Continue");
    expect(detail(message(), { queuedInapp: 1 })).toContain("Continue");
    expect(detail(message(), { queuedPush: 0, queuedInapp: 0 })).not.toContain("Continue");
  });
  it("the email-only Continue condition is unchanged", () => {
    expect(detail(message({ channels: ["email"] }), { email: 3, queuedEmail: 3 })).toContain("Continue");
    expect(detail(message({ channels: ["email"] }), { email: 3, queuedEmail: 0 })).not.toContain("Continue");
  });
});

describe("outcome unknown on the page", () => {
  it("says 'Outcome unknown: N' when there are N, and nothing when there are none", () => {
    expect(detail(message({ status: "sent" }), { unknownOutcome: 3 })).toContain("Outcome unknown: 3");
    expect(detail(message({ status: "sent" }), { unknownOutcome: 0 })).not.toContain("Outcome unknown");
    expect(detail(message({ status: "sent" }), {})).not.toContain("Outcome unknown");
  });
});

describe("the push and in-app claims panel is read-only", () => {
  const html = renderToStaticMarkup(<DeliveryClaimsPanel nowMs={NOW} claims={[row({ id: "a" }), row({ id: "b", claimed_at: "2026-11-29T12:10:00Z" }), row({ id: "c", channel: "inapp" })]} />);
  it("lists kind, channel, count and age", () => {
    expect(html).toContain("admin_message · push · 2 · oldest 30 min");
    expect(html).toContain("admin_message · inapp · 1");
  });
  it("has no resolve control: no form, no button, no hidden claim id, no Mark sent or Release", () => {
    for (const forbidden of ["<form", "<button", "claimId", "Mark sent", "Release for retry", "mark_sent", "release_for_retry"]) expect(html).not.toContain(forbidden);
  });
  it("an empty list says None", () => expect(renderToStaticMarkup(<DeliveryClaimsPanel nowMs={NOW} claims={[]} />)).toContain("None."));
});

describe("the email panel is unchanged", () => {
  it("still has Mark sent and Release for retry per row, and only email's wording", () => {
    const html = renderToStaticMarkup(<StaleClaimsPanel claims={[row({ id: "e1", channel: "email" })]} resolve={noop} />);
    expect(html).toContain("Emails with an unknown result");
    expect(html).toContain("Mark sent");
    expect(html).toContain("Release for retry");
    expect(html).not.toContain("Push and in-app");
  });
  it("the index shows the new panel after the email one, and not at all when the page did not supply it", () => {
    const props = { switches: ON, messages: [], limits: LIMITS, queued: 0, canEditLimits: false, setLimit: noop, resolveClaim: noop, staleClaims: [] };
    const without = renderToStaticMarkup(<MessagesIndexView {...props} />);
    const withIt = renderToStaticMarkup(<MessagesIndexView {...props} staleDeliveryClaims={[]} nowMs={NOW} />);
    expect(without).not.toContain("Push and in-app");
    expect(withIt.indexOf("Emails with an unknown result")).toBeLessThan(withIt.indexOf("Push and in-app deliveries"));
  });
});

describe("the promotions column is pinned", () => {
  it("the in-app consent reads email_promotions, and push reads push_enabled / push_promotions", () => {
    const real = readFileSync(join(__dirname, "../../src/lib/notifications/admin-messages/dispatch-real.ts"), "utf8");
    expect(real).toContain('"user_id, push_enabled, push_promotions, email_promotions"');
    expect(real).toMatch(/emailPromotions: p\.email_promotions === true/);
    const core = readFileSync(join(__dirname, "../../src/lib/notifications/admin-messages/dispatch.ts"), "utf8");
    expect(core).toContain("prefs.get(userId)?.emailPromotions !== true");
  });
});
