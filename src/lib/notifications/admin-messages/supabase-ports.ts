import { adminMessageRecipientsTable, adminMessagesTable, deliveriesTable, type NotificationClient } from "@/lib/notifications/contract-db";
import type { AdminRecipientOutcome } from "@/lib/notifications/contract";
import type { EmailClaimLedger, EmailSendStore, MessageForSend, RecipientDirectory, RecipientRecord } from "./ports";

/**
 * The real stores behind the email runner's ports, over a service-role client. The database's own error text is not echoed anywhere: it can carry a value.
 */

/** The database's row cap per read (Supabase max_rows). A page this long means there may be more. */
export const QUEUE_PAGE_SIZE = 1000;

function fail(what: string): never {
  throw new Error(`admin email send: could not ${what}`);
}

export function emailSendStoreFromClient(client: NotificationClient): EmailSendStore {
  return {
    async getMessage(messageId) {
      const { data, error } = await adminMessagesTable(client)
        .select("id, kind, title, body, link_path, channels, consent_line, status")
        .eq("id", messageId)
        .maybeSingle();
      if (error) fail("read the message");
      return (data ?? null) as MessageForSend | null;
    },

    async queuedEmailRecipientIds(messageId) {
      // The database returns at most QUEUE_PAGE_SIZE rows per read (max_rows), so the queue is read in keyset pages: user_id > the last id seen. Not offset paging: an outcome written
      // by a concurrent run removes rows from this "empty outcome" set, and an offset would then skip people.
      const ids: string[] = [];
      let after: string | null = null;
      for (;;) {
        let query = adminMessageRecipientsTable(client).select("user_id").eq("message_id", messageId).eq("to_email", true).is("email_outcome", null);
        if (after !== null) query = query.gt("user_id", after);
        const { data, error } = await query.order("user_id", { ascending: true }).limit(QUEUE_PAGE_SIZE);
        if (error) fail("read the queued recipients");
        const page = ((data ?? []) as { user_id: string }[]).map((row) => row.user_id);
        ids.push(...page);
        if (page.length < QUEUE_PAGE_SIZE) return ids;
        after = page[page.length - 1];
      }
    },

    async emailRecipientCounts(messageId) {
      const head = { count: "exact" as const, head: true };
      const total = await adminMessageRecipientsTable(client).select("id", head).eq("message_id", messageId).eq("to_email", true);
      if (total.error) fail("count the email recipients");
      const settled = await adminMessageRecipientsTable(client).select("id", head).eq("message_id", messageId).eq("to_email", true).not("email_outcome", "is", null);
      if (settled.error) fail("count the settled email recipients");
      return { expected: total.count ?? 0, settled: settled.count ?? 0 };
    },

    async setEmailOutcome(messageId, userIds, outcome: AdminRecipientOutcome) {
      if (userIds.length === 0) return;
      const { error } = await adminMessageRecipientsTable(client)
        .update({ email_outcome: outcome })
        .eq("message_id", messageId)
        .in("user_id", [...userIds]);
      if (error) fail("record the email outcomes");
    },
  };
}

/** Looks recipients up at the moment a batch is built: the address, the person's own unsubscribe token, and whether they have switched this stream off. */
export function recipientDirectoryFromClient(client: NotificationClient): RecipientDirectory {
  return {
    async lookup(userIds, stream) {
      const out = new Map<string, RecipientRecord>();
      if (userIds.length === 0) return out;
      const ids = [...userIds];
      const { data: profiles, error: profilesError } = await client
        .from("profiles")
        .select("id, email, first_name, deletion_requested_at")
        .in("id", ids);
      if (profilesError) fail("read the recipients");
      const { data: prefs, error: prefsError } = await client
        .from("email_preferences")
        .select("user_id, unsubscribe_token, email_announcements, email_promotions")
        .in("user_id", ids);
      if (prefsError) fail("read the recipients' preferences");

      const prefsById = new Map((prefs ?? []).map((p) => [p.user_id, p]));
      for (const p of profiles ?? []) {
        const pref = prefsById.get(p.id);
        const column = stream === "promotions" ? pref?.email_promotions : pref?.email_announcements;
        out.set(p.id, {
          present: true,
          deleting: p.deletion_requested_at !== null,
          email: p.email && p.email.trim() ? p.email : null,
          unsubscribeToken: pref?.unsubscribe_token ?? null,
          firstName: p.first_name ?? null,
          optedOut: column === false || column === undefined,
        });
      }
      return out;
    },
  };
}

/**
 * The delivery ledger's mass-email claim counts, with the claim function's own predicates (migration 0265): channel email, kind admin_message, released_at null; the 24-hour window is
 * claimed_at > now - 24h and the month is claimed_at >= the first instant of the UTC month. Two head counts, no rows, no person.
 */
export function emailClaimLedgerFromClient(client: NotificationClient): EmailClaimLedger {
  return {
    async emailClaimCounts(nowMs) {
      const now = new Date(nowMs);
      const dayAgo = new Date(nowMs - 24 * 3_600_000).toISOString();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const head = { count: "exact" as const, head: true };
      const open = () => deliveriesTable(client).select("id", head).eq("kind", "admin_message").eq("channel", "email").is("released_at", null);
      const day = await open().gt("claimed_at", dayAgo);
      if (day.error || day.count === null) fail("count the mass-email claims of the last 24 hours");
      const month = await open().gte("claimed_at", monthStart);
      if (month.error || month.count === null) fail("count the mass-email claims of this month");
      return { claims24h: day.count, claimsMonth: month.count };
    },
  };
}
