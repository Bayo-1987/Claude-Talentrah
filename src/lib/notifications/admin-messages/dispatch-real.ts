import "server-only";
import { isFeatureEnabled } from "@/lib/flags/read";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  adminMessageRecipientsTable,
  adminMessagesTable,
  claimNotification,
  deliveriesTable,
  finishAdminMessageSend,
  markNotificationSent,
  recordAdminMessageProgress,
  releaseNotification,
  type NotificationClient,
} from "@/lib/notifications/contract-db";
import { deliverPush } from "@/lib/notifications/push/deliver";
import { createDeliverDeps } from "@/lib/notifications/push/wiring";
import { dispatchAdminMessage, type DispatchDeps, type DispatchMessage, type DispatchOptions, type DispatchPrefs, type DispatchResult, type DispatchStore } from "./dispatch";

function fail(what: string): never {
  throw new Error(`admin message dispatch: could not ${what}`);
}

/** The real stores behind the dispatcher's port, over a service-role client. The database's own error text is never echoed. */
export function dispatchStoreFromClient(client: NotificationClient): DispatchStore {
  return {
    async getMessage(messageId) {
      const { data, error } = await adminMessagesTable(client).select("id, kind, title, body, link_path, channels, status").eq("id", messageId).maybeSingle();
      if (error) fail("read the message");
      return (data ?? null) as DispatchMessage | null;
    },
    async queuedInapp(messageId) {
      const { data: recipients, error } = await adminMessageRecipientsTable(client).select("user_id").eq("message_id", messageId).eq("to_inapp", true).order("user_id", { ascending: true });
      if (error) fail("read the in-app recipients");
      const { data: handled, error: claimsError } = await deliveriesTable(client).select("user_id").eq("subject_id", messageId).eq("kind", "admin_message").eq("channel", "inapp");
      if (claimsError) fail("read the in-app claims");
      const done = new Set(((handled ?? []) as { user_id: string }[]).map((r) => r.user_id));
      return ((recipients ?? []) as { user_id: string }[]).map((r) => r.user_id).filter((id) => !done.has(id));
    },
    async queuedPush(messageId) {
      const { data, error } = await adminMessageRecipientsTable(client).select("user_id").eq("message_id", messageId).eq("to_push", true).is("push_outcome", null).order("user_id", { ascending: true });
      if (error) fail("read the push recipients");
      return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
    },
    async setPushOutcome(messageId, userIds, outcome) {
      if (userIds.length === 0) return;
      const { error } = await adminMessageRecipientsTable(client).update({ push_outcome: outcome }).eq("message_id", messageId).in("user_id", [...userIds]);
      if (error) fail("record the push outcomes");
    },
    async openClaims(messageId) {
      const { data, error } = await deliveriesTable(client).select("user_id, channel, claimed_at").eq("subject_id", messageId).eq("kind", "admin_message").is("sent_at", null).is("released_at", null);
      if (error) fail("read the open claims");
      const rows = (data ?? []) as { user_id: string; channel: "inapp" | "push" | "email"; claimed_at: string }[];
      // A push claim counts only while the person's push outcome is empty: once a result is recorded the claim is history.
      const stillQueued = new Set(await this.queuedPush(messageId));
      return rows.filter((r) => r.channel !== "push" || stillQueued.has(r.user_id)).map((r) => ({ userId: r.user_id, channel: r.channel, claimedAt: r.claimed_at }));
    },
    async prefs(userIds) {
      const out = new Map<string, DispatchPrefs>();
      if (userIds.length === 0) return out;
      const { data, error } = await client.from("email_preferences").select("user_id, push_enabled, push_promotions, email_promotions").in("user_id", [...userIds]);
      if (error) fail("read the preferences");
      for (const p of data ?? []) out.set(p.user_id, { pushEnabled: p.push_enabled === true, pushPromotions: p.push_promotions === true, emailPromotions: p.email_promotions === true });
      return out;
    },
    async unavailable(userIds) {
      if (userIds.length === 0) return new Set();
      const { data, error } = await client.from("profiles").select("id, deletion_requested_at").in("id", [...userIds]);
      if (error) fail("read the recipients");
      const live = new Set((data ?? []).filter((p) => p.deletion_requested_at === null).map((p) => p.id));
      return new Set(userIds.filter((id) => !live.has(id)));
    },
  };
}

export function createDispatchDeps(client: NotificationClient = createServiceRoleClient()): DispatchDeps {
  const pushDeps = createDeliverDeps();
  return {
    store: dispatchStoreFromClient(client),
    flags: (key) => isFeatureEnabled(key),
    now: () => new Date(),
    writeInbox: async (userId, content) => {
      const { error } = await client.from("user_notifications").insert({ user_id: userId, type: "admin_message", title: content.title, body: content.body, link: content.link });
      if (error) fail("write the inbox row");
    },
    claim: (args) => claimNotification(client, args),
    release: (args) => releaseNotification(client, args),
    markSent: (args) => markNotificationSent(client, args),
    deliverPush: (request) => deliverPush(pushDeps, request),
    recordProgress: (args) => recordAdminMessageProgress(client, args),
    finish: (messageId) => finishAdminMessageSend(client, { p_message: messageId }),
    log: (line) => console.info(line),
  };
}

/** Delivers the in-app and push channels of one message with the real database. Email is not touched here. */
export function dispatchAdminMessageReal(messageId: string, options?: DispatchOptions): Promise<DispatchResult> {
  return dispatchAdminMessage(createDispatchDeps(), messageId, options);
}
