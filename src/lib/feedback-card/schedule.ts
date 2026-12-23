/**
 * When the feedback card may open by itself (FEEDBACK-WIDGET-1; the owner's numbers). Kept in this browser only, under keys that carry the user's id, so two people
 * sharing a browser never inherit each other's state. Every read and write is guarded: with storage blocked nothing throws, and the card never opens by itself,
 * because it could not remember having done so and would open on every page.
 *
 *   - it opens on the third distinct visit day, or after a first apply (first-apply.ts), whichever comes first;
 *   - once shown, ✕'d or answered, not again for 30 days;
 *   - "Not now" lets it come back after 14.
 */
export const VISIT_DAYS_NEEDED = 3;
export const CAP_DAYS = 30;
export const SNOOZE_DAYS = 14;

export type CardStorage = Pick<Storage, "getItem" | "setItem">;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Named in the Data & Cookie Notice. Every key is this, then the user's id, then what it holds. */
export const FEEDBACK_CARD_STORAGE = "talentrah:feedback-card";
type StoredName = "visit-days" | "next-at" | "applied";
export const storageKey = (userId: string, name: StoredName) => `${FEEDBACK_CARD_STORAGE}:${userId}:${name}`;

function read(storage: CardStorage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** False when the value could not be kept. */
function write(storage: CardStorage | null, userId: string, name: StoredName, value: string): boolean {
  if (!storage) return false;
  try {
    // Spelled out here, not through storageKey(): the notice guard reads the key from this line.
    storage.setItem(`${FEEDBACK_CARD_STORAGE}:${userId}:${name}`, value);
    return true;
  } catch {
    return false;
  }
}

function visitDays(storage: CardStorage | null, userId: string): string[] {
  try {
    const value: unknown = JSON.parse(read(storage, storageKey(userId, "visit-days")) ?? "[]");
    return Array.isArray(value) ? value.filter((d): d is string => typeof d === "string") : [];
  } catch {
    return [];
  }
}

/** Notes today, in the device's own calendar. Only the first few days are kept: past the trigger there is nothing to count. */
export function recordVisit(storage: CardStorage | null, userId: string, now: Date): void {
  const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  const days = visitDays(storage, userId);
  if (days.includes(today) || days.length >= VISIT_DAYS_NEEDED) return;
  write(storage, userId, "visit-days", JSON.stringify([...days, today]));
}

export function visitDaysReached(storage: CardStorage | null, userId: string): boolean {
  return visitDays(storage, userId).length >= VISIT_DAYS_NEEDED;
}

/** The server has said this person applied. Kept so it is asked once, and so the card can wait for a page that shows it. */
export function recordApply(storage: CardStorage | null, userId: string): void {
  write(storage, userId, "applied", "1");
}

export function applyRecorded(storage: CardStorage | null, userId: string): boolean {
  return read(storage, storageKey(userId, "applied")) === "1";
}

/** Whether the cap and the snooze allow the card to open by itself now. False when storage cannot be read. */
export function canAutoOpen(storage: CardStorage | null, userId: string, now: number): boolean {
  if (!storage) return false;
  try {
    const next = Number(storage.getItem(storageKey(userId, "next-at")) ?? 0);
    return !Number.isFinite(next) || now >= next;
  } catch {
    return false;
  }
}

const holdUntil = (storage: CardStorage | null, userId: string, until: number) => write(storage, userId, "next-at", String(until));

/** The card has opened by itself. Returns false when that could not be remembered. */
export function markShown(storage: CardStorage | null, userId: string, now: number): boolean {
  return holdUntil(storage, userId, now + CAP_DAYS * DAY_MS);
}

export function markAnswered(storage: CardStorage | null, userId: string, now: number): void {
  holdUntil(storage, userId, now + CAP_DAYS * DAY_MS);
}

/** "Not now": sooner than the cap, on purpose. */
export function snooze(storage: CardStorage | null, userId: string, now: number): void {
  holdUntil(storage, userId, now + SNOOZE_DAYS * DAY_MS);
}
