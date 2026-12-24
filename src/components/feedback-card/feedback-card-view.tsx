import type { CSSProperties, RefObject } from "react";
import { TextArea } from "@/components/ui/text-area";
import { buttonClasses } from "@/lib/button-classes";
import { COMMENT_MAX } from "@/lib/feedback-card/types";

/**
 * The feedback card's markup (FEEDBACK-WIDGET-1): no state, no storage, no request, so it can be rendered and checked on the server. The behaviour is in feedback-card.tsx.
 *
 * A corner card, not a modal: the page behind it stays usable and nothing steals focus when it opens by itself. It has no shadow and no motion to reduce.
 *
 * TWO STEPS (FEEDBACK-CARD-2). "invite" is what a card that opened by itself shows first: the title, one line and two buttons. "question" is the rating and comment.
 *
 * HEIGHT. The limit takes off the install strip as well as the space under and over the card: the card sits on the strip, and on a short screen its top would
 * otherwise slide under the masthead, which draws over it.
 *
 * ROUNDED, AND ONLY HERE. The rest of the app is square; the owner made an exception for this card. Its pill buttons override the shared button classes with Tailwind's
 * important suffix, so the shared classes stay as they are. The small "Feedback" button that opens it stays square.
 *
 * WHERE IT STANDS. Bottom right, above the install strip (`--farah-strip-h`, published by the strip). On a phone the seeker's Farah launcher is bottom LEFT, so the open
 * card stands above that row; the small button shares the row, except on very narrow screens where the launcher's first-visit pill would reach it. From 760px the seeker
 * shell has the 280px Farah column on the right (plus its hairline), so the card stands left of it, inside the 1360px page; the employer shell has no such column and a
 * 1120px page.
 */
export interface FeedbackCardViewProps {
  open: boolean;
  step: "invite" | "question";
  /** The elements the controller moves focus to. */
  cardRef?: RefObject<HTMLDivElement | null>;
  launcherRef?: RefObject<HTMLButtonElement | null>;
  /** Whether a closed card leaves its small button behind. Off on the job listings. */
  launcher?: boolean;
  layout: "seeker" | "employer";
  rating: number | null;
  comment: string;
  error: string | null;
  pending: boolean;
  onOpen: () => void;
  onGive: () => void;
  /** Focus arrived in the card from this element (or from nowhere). */
  onFocusFrom: (from: EventTarget | null) => void;
  onClose: () => void;
  onNotNow: () => void;
  onRate: (rating: number) => void;
  onComment: (comment: string) => void;
  onSubmit: () => void;
}

const TITLE_ID = "feedback-card-title";
const QUESTION_ID = "feedback-card-question";

/** The header: small dots over a wash from the card colour to the soft accent, drawn in CSS. */
const DOTTED: CSSProperties = {
  backgroundImage: "radial-gradient(color-mix(in oklch, var(--rust) 35%, transparent) 1.2px, transparent 1.7px), linear-gradient(135deg, var(--card), var(--rust-soft))",
  backgroundSize: "14px 14px, 100% 100%",
};

const NOT_NOW = `${buttonClasses("ghost", "sm")} min-h-11 text-ink! hover:text-rust!`;
const PILL = `${buttonClasses("primary", "sm")} min-h-11 rounded-full! px-6!`;

/** The bottom inset, above the install strip; `raise` is the extra that clears the Farah launcher's row. */
const CARD_PLACE: Record<FeedbackCardViewProps["layout"], string> = {
  seeker:
    "right-4 bottom-[calc(84px+env(safe-area-inset-bottom)+var(--farah-strip-h,0px))] min-[760px]:right-[calc(max(0px,(100vw-1360px)/2)+297px)] min-[760px]:bottom-[calc(16px+var(--farah-strip-h,0px))]",
  employer:
    "right-4 bottom-[calc(16px+env(safe-area-inset-bottom)+var(--farah-strip-h,0px))] min-[760px]:right-[calc(max(0px,(100vw-1120px)/2)+16px)]",
};
const LAUNCHER_PLACE: Record<FeedbackCardViewProps["layout"], string> = {
  seeker:
    "right-4 bottom-[calc(22px+env(safe-area-inset-bottom)+var(--farah-strip-h,0px))] max-[359px]:bottom-[calc(84px+env(safe-area-inset-bottom)+var(--farah-strip-h,0px))] min-[760px]:right-[calc(max(0px,(100vw-1360px)/2)+297px)] min-[760px]:bottom-[calc(16px+var(--farah-strip-h,0px))]",
  employer: CARD_PLACE.employer,
};

/** Five mouths, from a deep frown to a wide smile. */
const FACES = [
  { label: "Very bad", mouth: "M8 17q4-5 8 0" },
  { label: "Bad", mouth: "M8 16q4-2.5 8 0" },
  { label: "Okay", mouth: "M8 15.5h8" },
  { label: "Good", mouth: "M8 14.5q4 2.5 8 0" },
  { label: "Very good", mouth: "M7.5 14q4.5 6 9 0" },
] as const;

function Face({ mouth }: { mouth: string }) {
  return (
    <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="12" cy="12" r="10.25" />
      <path d="M8.5 9.5h.01M15.5 9.5h.01" strokeWidth="2.25" />
      <path d={mouth} />
    </svg>
  );
}

// The two refs are taken out on their own: read off `p`, the lint rule would treat every other prop as a ref too.
export function FeedbackCardView({ cardRef, launcherRef, ...p }: FeedbackCardViewProps) {
  if (!p.open) {
    if (p.launcher === false) return null;
    return (
      <button
        ref={launcherRef}
        type="button"
        data-testid="feedback-launcher"
        onClick={p.onOpen}
        aria-haspopup="dialog"
        className={`fixed z-[18] min-h-11 min-w-11 border-[1.5px] border-ink bg-card px-3 font-body text-[13px] font-semibold text-ink hover:border-rust hover:text-rust print:hidden ${LAUNCHER_PLACE[p.layout]}`}
      >
        Feedback
      </button>
    );
  }

  return (
    <div
      ref={cardRef}
      data-testid="feedback-card"
      role="dialog"
      aria-labelledby={TITLE_ID}
      aria-describedby={QUESTION_ID}
      tabIndex={-1}
      onFocus={(e) => p.onFocusFrom(e.relatedTarget)}
      onKeyDown={(e) => {
        if (e.key === "Escape") p.onClose();
      }}
      className={`fixed z-[19] max-h-[calc(100dvh-180px-var(--farah-strip-h,0px))] w-[min(320px,calc(100vw-32px))] overflow-y-auto rounded-[14px] border-[1.5px] border-ink bg-card p-2 font-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rust print:hidden ${CARD_PLACE[p.layout]}`}
    >
      {/* On a short screen the header gives up its height, so the controls under it are not pushed out of the card. */}
      <div style={DOTTED} className="relative flex min-h-[128px] items-center justify-center rounded-[10px] px-4 py-3 text-center [@media(max-height:600px)]:min-h-[60px] [@media(max-height:600px)]:px-11">
        <h2 id={TITLE_ID} className="m-0 font-display text-[22px] leading-[1.25] font-semibold text-ink [@media(max-height:600px)]:text-[18px]">
          Help shape Talentrah
        </h2>
        <button type="button" aria-label="Close" onClick={p.onClose} className="absolute top-0.5 right-0.5 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink hover:text-rust">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>

      {p.step === "invite" ? (
        <div className="flex flex-col gap-3 px-2.5 pt-3 pb-1">
          <p id={QUESTION_ID} className="text-[14px] leading-[1.6] text-ink">
            Tell us how it&apos;s working for you. It takes under a minute.
          </p>
          <div className="flex items-center justify-end gap-4">
            <button type="button" onClick={p.onNotNow} className={NOT_NOW}>
              Not now
            </button>
            <button type="button" onClick={p.onGive} className={PILL}>
              Give feedback
            </button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3 px-2.5 pt-3 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            p.onSubmit();
          }}
        >
          <p id={QUESTION_ID} className="text-[14px] leading-[1.6] text-ink">
            How is Talentrah working for you?
          </p>
          <fieldset className="m-0 flex justify-between border-0 p-0">
            <legend className="sr-only">Your rating, from 1 (very bad) to 5 (very good)</legend>
            {FACES.map((face, i) => (
              <label
                key={face.label}
                className={`relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border-[1.5px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-rust ${
                  p.rating === i + 1 ? "border-ink bg-rust-soft text-rust" : "border-transparent text-ink-soft hover:text-rust"
                }`}
              >
                <input
                  type="radio"
                  name="feedback-card-rating"
                  value={i + 1}
                  checked={p.rating === i + 1}
                  onChange={() => p.onRate(i + 1)}
                  aria-label={`${i + 1} of 5: ${face.label}`}
                  className="absolute inset-0 m-0 cursor-pointer opacity-0"
                />
                <Face mouth={face.mouth} />
              </label>
            ))}
          </fieldset>

          <TextArea
            label="Anything to add? (optional)"
            hideLabel
            placeholder="Anything to add? (optional)"
            className="rounded-[10px]"
            value={p.comment}
            onChange={(e) => p.onComment(e.target.value)}
            limit={COMMENT_MAX}
            counterFrom={COMMENT_MAX - 200}
          />

          {p.error && (
            <p role="alert" className="text-[13px] leading-[1.5] text-rust">
              {p.error}
            </p>
          )}

          <div className="flex items-center justify-end gap-4">
            <button type="button" onClick={p.onNotNow} className={NOT_NOW}>
              Not now
            </button>
            <button type="submit" disabled={p.rating === null || p.pending} className={`${PILL} min-w-[96px]`}>
              {p.pending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
