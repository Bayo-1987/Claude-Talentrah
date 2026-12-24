/**
 * Where the card may open BY ITSELF (FEEDBACK-CARD-3). It only reads the page as drawn; nothing is stored. A card the person opens by hand is not limited by this.
 *
 *   - never while a dialog is open;
 *   - never on top of a form with something to type into (a form that is only a button, like Save on a job card, is not one), except on the job listings, at any width:
 *     there it opens whatever is on the page, and instead steps aside while anything is being typed into. The listings are drawn after a loading state and the search box
 *     lands where the card goes at some widths, so measuring there gave whichever answer the loading order gave;
 *   - on a job's own page, only where the Farah column shows (not on a phone), and never on top of Apply or Save. Neither to be found means no.
 *
 * It is judged once per page, when the card opens: scrolling afterwards is not watched.
 */
import { isPhoneWidth } from "@/lib/farah/launcher-rules";
import { isJobDetailPath, isJobListPath } from "./routes";

export const DIALOGS = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';
/** Save and Apply in any of its forms, inside the job page's marked wrapper. "Tailor my resume" and Farah's menu beside them are not among them. */
export const APPLY_OR_SAVE = "[data-apply-or-save] a, [data-apply-or-save] button";
const FIELDS = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea';

const drawn = (el: Element) => el.getClientRects().length > 0 && (el.checkVisibility?.({ visibilityProperty: true }) ?? true);
const all = (doc: Document, selector: string) => Array.from(doc.querySelectorAll(selector)).filter(drawn);

const TYPED = `${FIELDS}:not([type="checkbox"]):not([type="radio"])`;
/** The job listings: the invitation opens whatever is on the page, and steps aside for typing. */
export const opensOverPage = (pathname: string) => isJobListPath(pathname);
/** Whether this is something a person types into (or picks from), and not part of the card. */
export function isTypingField(target: unknown, card: Element | null): boolean {
  const el = target as Partial<HTMLElement> | null | undefined;
  return Boolean(el && (el.matches?.(TYPED) || el.isContentEditable) && !card?.contains(el as Node));
}

/** Before the card is drawn: whether this page could take it at all. */
export function mayOpenByItself(pathname: string, widthPx: number, doc: Document | undefined): boolean {
  if (isJobDetailPath(pathname) && (isPhoneWidth(widthPx) || !doc?.querySelectorAll || all(doc, APPLY_OR_SAVE).length === 0)) return false;
  return !doc?.querySelectorAll || all(doc, DIALOGS).length === 0;
}

/** Once it is drawn, before the browser paints it: whether it stands on something it must not. */
export function coversPage(card: Element | null, pathname: string, doc: Document | undefined): boolean {
  if (!card || !doc?.querySelectorAll || opensOverPage(pathname)) return false;
  const mine = card.getBoundingClientRect();
  const under = (el: Element) => {
    const at = el.getBoundingClientRect();
    return mine.left < at.right && at.left < mine.right && mine.top < at.bottom && at.top < mine.bottom;
  };
  if (isJobDetailPath(pathname) && all(doc, APPLY_OR_SAVE).some(under)) return true;
  return all(doc, "form").some((form) => !card.contains(form) && form.querySelector(FIELDS) !== null && under(form));
}
