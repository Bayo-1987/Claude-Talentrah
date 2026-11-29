import { BorderedCard, EyebrowLabel } from "@/components/ui";
import type { StaleClaimRow } from "@/lib/notifications/contract";
import { ActionForm, type MessageAction } from "./action-form";
import { STALE_CLAIM_EXPLAINER } from "./texts";

/** Open email claims older than 30 minutes: an id and a time per row. No person, no address. */
export function StaleClaimsPanel({ claims, resolve }: { claims: StaleClaimRow[]; resolve: MessageAction }) {
  return (
    <BorderedCard className="flex flex-col gap-4 p-5">
      <EyebrowLabel>Emails with an unknown result</EyebrowLabel>
      <p className="text-[13.5px] text-ink-soft">{STALE_CLAIM_EXPLAINER}</p>
      {claims.length === 0 ? (
        <p className="font-display text-[14px] italic text-ink-soft">None. Every email has a result.</p>
      ) : (
        <ul className="flex list-none flex-col gap-4 p-0">
          {claims.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-6 border-t border-line pt-3">
              <p className="text-[13.5px]">Claimed {c.claimed_at.slice(0, 16).replace("T", " ")} UTC</p>
              <ActionForm action={resolve} targetId={c.id} hidden={{ claimId: c.id, resolution: "mark_sent" }} label="Mark sent" variant="secondary" />
              <ActionForm action={resolve} targetId={c.id} hidden={{ claimId: c.id, resolution: "release_for_retry" }} label="Release for retry" variant="secondary" />
            </li>
          ))}
        </ul>
      )}
    </BorderedCard>
  );
}

/**
 * Open push and in-app deliveries whose result is unknown, grouped by kind and channel: how many, and how long the oldest has been open. READ ONLY, on purpose: marking or releasing one of
 * these would need a database change that has not been made (backlog ADMIN-MSG-STALE-RESOLVE-1), and releasing a claim that did reach a phone could send it twice. No person, no address.
 */
export function DeliveryClaimsPanel({ claims, nowMs }: { claims: StaleClaimRow[]; nowMs: number }) {
  const groups = new Map<string, { kind: string; channel: string; count: number; oldest: number }>();
  for (const c of claims) {
    const key = `${c.kind}|${c.channel}`;
    const at = new Date(c.claimed_at).getTime();
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      g.oldest = Math.min(g.oldest, at);
    } else groups.set(key, { kind: c.kind, channel: c.channel, count: 1, oldest: at });
  }
  return (
    <BorderedCard className="flex flex-col gap-4 p-5">
      <EyebrowLabel>Push and in-app deliveries with an unknown result</EyebrowLabel>
      <p className="text-[13.5px] text-ink-soft">These are listed only. A message is still finished once they are older than fifteen minutes, and each one is counted as failed.</p>
      {groups.size === 0 ? (
        <p className="font-display text-[14px] italic text-ink-soft">None.</p>
      ) : (
        <ul className="flex list-none flex-col gap-2 p-0">
          {[...groups.values()].map((g) => (
            <li key={`${g.kind}|${g.channel}`} className="border-t border-line pt-2 text-[13.5px]">
              {g.kind} · {g.channel} · {g.count} · oldest {Math.max(0, Math.round((nowMs - g.oldest) / 60_000))} min
            </li>
          ))}
        </ul>
      )}
    </BorderedCard>
  );
}
