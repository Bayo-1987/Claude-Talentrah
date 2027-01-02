/**
 * `emails.send` does not throw when the provider refuses a message: it resolves with `{ error }`. A sender that records, counts or
 * releases something after a send has to read it. Only the error's name is kept: the message can quote the recipient.
 */
export interface SendRefusal {
  name: string;
  /** The day's or month's allowance is used up, so a run should stop and leave the rest for later. */
  quota: boolean;
}

const QUOTA_ERRORS: ReadonlySet<string> = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

export function sendRefusal(result: { error?: { name?: string } | null } | null | undefined): SendRefusal | null {
  const error = result?.error;
  if (!error) return null;
  const name = error.name || "unknown_error";
  return { name, quota: QUOTA_ERRORS.has(name) };
}

/** `onQuota` says what the caller does about a quota, for the log line. */
export function logRefusal(tag: string, refusal: SendRefusal, onQuota = "stopping this run"): void {
  console.error(`[${tag}] send refused: ${refusal.name}${refusal.quota ? ` (quota reached, ${onQuota})` : ""}`);
}
