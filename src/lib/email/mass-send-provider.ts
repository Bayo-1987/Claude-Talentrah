import "server-only";
import { getResendClient } from "@/lib/resend/client";
import {
  DEFAULT_PROVIDER_DAILY_LIMIT,
  DEFAULT_PROVIDER_MONTHLY_LIMIT,
} from "@/lib/email/mass-send-config";
import type { MassEmail, MassMailProvider, ProviderSendResult, QuotaReading } from "@/lib/email/mass-send";

/**
 * The real provider behind the mass-send port.
 *
 * It reaches the provider's SDK object through `getResendClient()` (the one door the standing test requires) and uses ONLY the batch endpoint. It never calls the guarded
 * single-send method: the batch endpoint is not covered by that guard, so the deletion filtering happens before each batch in the runner, and the standing test
 * tests/email/mass-send-never-uses-the-guarded-send.test.ts keeps this file from reaching the single-send method.
 *
 * ── WHAT IS NOT PROVEN HERE ─────────────────────────────────────────────
 * No test in this repository calls the real provider. The header names below, and whether the two "quota" headers report what has been USED or what is LEFT, are taken from
 * the provider's documentation and have not been observed against a live response. They are read as "used so far" and turned into "left" with the plan limits in
 * mass-send-config.ts. If a header is missing or unreadable the reading is null for that field, and the runner refuses to start without any quota reading: the failure is "no
 * mass email", never "mass email with no limit". The first live send is the check; the owner turns `admin_email` on himself.
 */
export const QUOTA_HEADERS = {
  dailyUsed: "x-resend-daily-quota",
  monthlyUsed: "x-resend-monthly-quota",
  rateRemaining: "ratelimit-remaining",
  retryAfter: "retry-after",
} as const;

function headerNumber(headers: Record<string, string> | null | undefined, name: string): number | null {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const n = Number(headers[key]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

function limitFromEnv(name: string, fallback: number, env: Record<string, string | undefined>): number {
  const n = Number(env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Turns a response's headers into a quota reading. Exported so the parsing can be tested without a provider. */
export function parseQuotaHeaders(headers: Record<string, string> | null | undefined, env: Record<string, string | undefined> = process.env): QuotaReading | null {
  if (!headers) return null;
  const dailyUsed = headerNumber(headers, QUOTA_HEADERS.dailyUsed);
  const monthlyUsed = headerNumber(headers, QUOTA_HEADERS.monthlyUsed);
  const reading: QuotaReading = {
    rateRemaining: headerNumber(headers, QUOTA_HEADERS.rateRemaining),
    dailyRemaining: dailyUsed === null ? null : Math.max(0, limitFromEnv("MASS_EMAIL_PROVIDER_DAILY_LIMIT", DEFAULT_PROVIDER_DAILY_LIMIT, env) - dailyUsed),
    monthlyRemaining: monthlyUsed === null ? null : Math.max(0, limitFromEnv("MASS_EMAIL_PROVIDER_MONTHLY_LIMIT", DEFAULT_PROVIDER_MONTHLY_LIMIT, env) - monthlyUsed),
  };
  return reading.rateRemaining === null && reading.dailyRemaining === null && reading.monthlyRemaining === null ? null : reading;
}

type ProviderError = { name?: string; statusCode?: number | null } | null | undefined;

/** Sorts a provider error into the four answers the runner acts on. A name the provider adds later falls into "unknown": stop, never guess. */
export function classifyProviderError(error: ProviderError, headers: Record<string, string> | null | undefined, quota: QuotaReading | null): ProviderSendResult {
  const name = error?.name ?? "";
  if (name === "daily_quota_exceeded") return { kind: "quota_exceeded", scope: "daily" };
  if (name === "monthly_quota_exceeded") return { kind: "quota_exceeded", scope: "monthly" };
  if (name === "rate_limit_exceeded" || error?.statusCode === 429) {
    return { kind: "rate_limited", retryAfterSec: headerNumber(headers, QUOTA_HEADERS.retryAfter), quota };
  }
  if (name === "validation_error" || name === "invalid_parameter" || name === "missing_required_field" || name === "invalid_from_address" || name === "invalid_idempotency_key") {
    return { kind: "rejected" };
  }
  return { kind: "unknown" };
}

type QuotaUnreadableReason = "no_client" | "thrown_error" | "api_error" | "headers_missing";

/** Keeps a value a plain identifier or number, so nothing a provider put in a name field can carry an address or a key into a log. */
function safeToken(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,60}$/.test(value) ? value : typeof value === "number" && Number.isInteger(value) ? String(value) : "unknown";
}

/** The NAMES of the response headers that arrived, as plain lower-case identifiers, sorted, at most 40. Never a value. */
function safeHeaderNames(headers?: Record<string, string> | null): string[] {
  return Object.keys(headers ?? {}).filter((n) => /^[A-Za-z0-9_-]{1,60}$/.test(n)).map((n) => n.toLowerCase()).sort().slice(0, 40);
}

/**
 * Records WHY a quota read gave nothing, in one line, and returns null (the runner still refuses). Only the reason and, for an error, its NAME and HTTP status are written:
 * never a key, an address, a header value or an error message. When the headers are missing it also lists the NAMES of the headers that did arrive, plus the HTTP status.
 */
function unreadable(reason: QuotaUnreadableReason, name?: unknown, status?: unknown, headers?: Record<string, string> | null): null {
  const parts = [`reason=${reason}`];
  if (reason === "thrown_error" || reason === "api_error") parts.push(`name=${safeToken(name)}`);
  if (reason === "api_error") parts.push(`status=${safeToken(status)}`);
  if (reason === "headers_missing") {
    const names = safeHeaderNames(headers);
    parts.push(`header_names=${names.length ? names.join(",") : "none"}`, `status=${safeToken(status)}`);
  }
  console.warn(`[mass-email] quota_unreadable ${parts.join(" ")}`);
  return null;
}

/**
 * A reading that has a rate figure but neither a daily nor a monthly one is returned as it always was, but the runner then has no room figure to act on. Records, in one line, the HTTP status, the
 * header NAMES that arrived and which of the three figures were parsed (y or n), so the first live response says what the provider sent. Names and y/n only: no header value, no figure.
 */
function partialQuota(reading: QuotaReading, status: unknown, headers?: Record<string, string> | null): void {
  const yn = (v: number | null) => (v === null ? "n" : "y");
  const names = safeHeaderNames(headers);
  console.warn(
    `[mass-email] quota_partial status=${safeToken(status)} header_names=${names.length ? names.join(",") : "none"} parsed=rate:${yn(reading.rateRemaining)},daily:${yn(reading.dailyRemaining)},monthly:${yn(reading.monthlyRemaining)}`,
  );
}

type BatchClient = NonNullable<ReturnType<typeof getResendClient>>;

export function createResendMassProvider(getClient: () => BatchClient | null = getResendClient): MassMailProvider {
  return {
    async readQuota() {
      const client = getClient();
      if (!client) return unreadable("no_client");
      try {
        // A read call, not a send: it costs no email and carries the same response headers.
        const response = await client.domains.list();
        const reading = parseQuotaHeaders(response.headers);
        if (reading) {
          if (reading.dailyRemaining === null && reading.monthlyRemaining === null) partialQuota(reading, (response as { status?: unknown }).status, response.headers);
          return reading;
        }
        const error = (response as { error?: ProviderError }).error;
        return error ? unreadable("api_error", error.name, error.statusCode) : unreadable("headers_missing", undefined, (response as { status?: unknown }).status, response.headers);
      } catch (thrown) {
        return unreadable("thrown_error", thrown instanceof Error ? thrown.name : undefined);
      }
    },

    async sendBatch(emails: MassEmail[], options: { idempotencyKey: string }): Promise<ProviderSendResult> {
      const client = getClient();
      if (!client) return { kind: "rejected" };
      try {
        const response = await client.batch.send(
          emails.map((e) => ({
            from: e.from,
            to: [e.to],
            subject: e.subject,
            html: e.html,
            text: e.text,
            headers: e.headers,
            ...(e.replyTo ? { replyTo: e.replyTo } : {}),
          })),
          { idempotencyKey: options.idempotencyKey },
        );
        const quota = parseQuotaHeaders(response.headers);
        if (response.error) return classifyProviderError(response.error, response.headers, quota);
        return { kind: "ok", quota };
      } catch {
        return { kind: "unknown" };
      }
    },
  };
}
