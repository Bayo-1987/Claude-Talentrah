import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { sendAdminAlert } from "@/lib/admin/alert-email";
import { absoluteUrl } from "@/lib/seo/site";

/**
 * The daily report of payments still `pending` (STUCK-PAYMENT-ALERT-1, PR 1).
 *
 * REPORT ONLY. It reads payment_transactions and emails the operator. It never asks Paystack, never fulfils, and writes nothing: a pending row is an outcome nobody has learned (an abandoned checkout, or a
 * charge whose webhook never arrived), and deciding which is a person's job until a later change. Do not import the fulfilment or reconcile code here.
 *
 * WHAT IS LISTED. With D = today (UTC), every pending row created in [D-2 00:00Z, D-1 00:00Z): all products, renewals included. A day is listed once, on the second morning after it, so a checkout still
 * in progress is not reported. Older pending rows are only counted and totalled. If nothing is in the list window, nothing is sent. A run that does not happen leaves that day's rows in the older totals.
 *
 * RECIPIENT. STUCK_PAYMENT_ALERT_EMAIL if set, else ADMIN_ALERT_EMAIL.
 */

const COLUMNS = "id, paystack_reference, amount, currency, product_type, renewal_for_pass_id, created_at";
/** A request size, not a promise: the server may return fewer, so the read goes on until a page comes back empty. */
const PAGE = 1000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface PendingRow {
  id: string;
  paystack_reference: string | null;
  amount: number;
  currency: string;
  product_type: string;
  renewal_for_pass_id: string | null;
  created_at: string;
}

export interface StuckPaymentDigestResult {
  outcome: "sent" | "nothing_new" | "no_recipient" | "send_failed";
  /** Rows in the list window. */
  listed: number;
  /** Pending rows older than the list window. */
  older: number;
}

/** Every pending row created before `before`, paged by id (a row that is paid between two pages cannot shift the others). Throws on any failed page: a partial list must not look like a full one. */
async function readPending(before: string): Promise<PendingRow[]> {
  const supabase = createServiceRoleClient();
  const rows: PendingRow[] = [];
  for (let after: string | null = null; ; ) {
    let query = supabase.from("payment_transactions").select(COLUMNS).eq("status", "pending").lt("created_at", before).order("id", { ascending: true }).limit(PAGE);
    if (after !== null) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`could not read the pending payments: ${error.message}`);
    const page = (data ?? []) as PendingRow[];
    if (page.length === 0) return rows;
    rows.push(...page);
    after = page[page.length - 1].id;
  }
}

const money = (currency: string, amount: number) => `${currency} ${amount.toLocaleString("en-US")}`;
const isRenewal = (r: PendingRow) => r.renewal_for_pass_id !== null || (r.paystack_reference ?? "").startsWith("talent_directory_subscription_renewal_");

function totals(rows: PendingRow[]): string {
  const byCurrency = new Map<string, number>();
  for (const r of rows) byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? 0) + Number(r.amount));
  return [...byCurrency].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => money(currency, amount)).join(" and ");
}

export function buildStuckPaymentEmail(listed: PendingRow[], older: PendingRow[], window: { start: Date; now: Date }): { subject: string; text: string } {
  const day = window.start.toISOString().slice(0, 10);
  const age = (r: PendingRow) => window.now.getTime() - Date.parse(r.created_at);
  const oldestFirst = [...listed].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const lines = [
    `${listed.length} payment${listed.length === 1 ? "" : "s"} started on ${day} (UTC) ${listed.length === 1 ? "is" : "are"} still pending.`,
    `Pending can mean an abandoned checkout, so check Paystack before acting. This email has not checked with Paystack and has changed nothing.`,
    ``,
    ...oldestFirst.map((r) => `  ${r.paystack_reference ?? "(no-reference)"}   ${money(r.currency, Number(r.amount))}   ${Math.floor(age(r) / HOUR)} h old   ${r.product_type}   ${isRenewal(r) ? "renewal" : "checkout"}`),
    ``,
    older.length === 0
      ? `Older pending payments (created before ${day}): none.`
      : `Older pending payments (created before ${day}): ${older.length}, ${totals(older)}; the oldest is ${Math.floor(Math.max(...older.map(age)) / DAY)} days old.`,
    `Finance page: ${absoluteUrl("/admin/finance")}`,
  ];
  return { subject: `Stuck payments: ${listed.length} pending to check`, text: lines.join("\n") };
}

/** One run. Throws if the rows cannot be read; a mail that cannot be sent is an outcome, not a throw. */
export async function runStuckPaymentDigest({ now = new Date() }: { now?: Date } = {}): Promise<StuckPaymentDigestResult> {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = new Date(today - 2 * DAY);
  const rows = await readPending(new Date(today - DAY).toISOString());

  const listed = rows.filter((r) => Date.parse(r.created_at) >= start.getTime());
  const older = rows.filter((r) => Date.parse(r.created_at) < start.getTime());
  const counts = { listed: listed.length, older: older.length };
  if (listed.length === 0) return { outcome: "nothing_new", ...counts };

  const to = process.env.STUCK_PAYMENT_ALERT_EMAIL?.trim() || process.env.ADMIN_ALERT_EMAIL?.trim();
  if (!to) return { outcome: "no_recipient", ...counts };

  const sent = await sendAdminAlert(buildStuckPaymentEmail(listed, older, { start, now }), { to });
  return { outcome: sent.sent ? "sent" : "send_failed", ...counts };
}
