/**
 * When the feedback card may open by itself (FEEDBACK-CARD-3; the owner's numbers). Kept in this browser only, under a key that carries the user's id, so two people
 * sharing a browser never inherit each other's state. Every read and write is guarded: with storage blocked nothing throws, and the card never opens by itself,
 * because it could not remember being told to go away.
 *
 *   - it opens from the first visit, and keeps opening until the person acts: being shown is not a rest;
 *   - "Not now" rests it 14 days; closing it (✕ or Escape) or answering rests it 30;
 *   - a rest never gets shorter: "Not now" on a card opened by hand during a 30-day rest leaves the 30.
 */
export const CAP_DAYS = 30;
export const SNOOZE_DAYS = 14;

export type CardStorage = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Named in the Data & Cookie Notice. Every key is this, then the user's id, then what it holds. */
export const FEEDBACK_CARD_STORAGE = "talentrah:feedback-card";
type StoredName = "next-at";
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

/** Whether a rest allows the card to open by itself now. False when storage cannot be read. */
export function canAutoOpen(storage: CardStorage | null, userId: string, now: number): boolean {
  if (!storage) return false;
  try {
    const next = Number(storage.getItem(storageKey(userId, "next-at")) ?? 0);
    return !Number.isFinite(next) || now >= next;
  } catch {
    return false;
  }
}

/**
 * Whether a rest could be written down, asked before the card opens by itself: a card that could not remember "Not now" would come back on every page. What it writes,
 * "may appear from now", rests nothing. Only for a card that may already open: it replaces the stored time.
 */
export function canRemember(storage: CardStorage | null, userId: string, now: number): boolean {
  return write(storage, userId, "next-at", String(now));
}

/** Rests the card until `days` from now, or until the rest already running ends, whichever is later. */
function rest(storage: CardStorage | null, userId: string, now: number, days: number): void {
  const held = Number(read(storage, storageKey(userId, "next-at")) ?? 0);
  write(storage, userId, "next-at", String(Math.max(Number.isFinite(held) ? held : 0, now + days * DAY_MS)));
}

export function markAnswered(storage: CardStorage | null, userId: string, now: number): void {
  rest(storage, userId, now, CAP_DAYS);
}

/** ✕ or Escape. */
export function markClosed(storage: CardStorage | null, userId: string, now: number): void {
  rest(storage, userId, now, CAP_DAYS);
}

/** "Not now": sooner than a close, on purpose. */
export function snooze(storage: CardStorage | null, userId: string, now: number): void {
  rest(storage, userId, now, SNOOZE_DAYS);
}

/** Removes what the retired visit-day and first-apply triggers stored for this person, so that only the time above is kept. */
export function forgetRetiredNotes(storage: CardStorage | null, userId: string): void {
  for (const name of ["visit-days", "applied"]) {
    try {
      storage?.removeItem?.(`${FEEDBACK_CARD_STORAGE}:${userId}:${name}`);
    } catch {
      // Blocked storage holds nothing to remove.
    }
  }
}
