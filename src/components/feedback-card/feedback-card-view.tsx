import { TextArea } from "@/components/ui/text-area";
import { buttonClasses } from "@/lib/button-classes";
import { COMMENT_MAX } from "@/lib/feedback-card/types";

/**
 * The feedback card's markup (FEEDBACK-WIDGET-1): no state, no storage, no request, so it can be rendered and checked on the server. The behaviour is in feedback-card.tsx.
 *
 * A corner card, not a modal: the page behind it stays usable and nothing steals focus when it opens by itself. It is a square bordered box in the system's own look, with
 * no motion to reduce.
 *
 * WHERE IT STANDS. Bottom right, above the install strip (`--farah-strip-h`, published by the strip). On a phone the seeker's Farah launcher is bottom LEFT, so the open
 * card stands above that row; the small button shares the row, except on very narrow screens where the launcher's first-visit pill would reach it. From 760px the seeker
 * shell has the 280px Farah column on the right (plus its hairline), so the card stands left of it, inside the 1360px page; the employer shell has no such column and a
 * 1120px page.
 */
export interface FeedbackCardViewProps {
  open: boolean;
  /** Whether a closed card leaves its small button behind. Off on the job listings. */
  launcher?: boolean;
  layout: "seeker" | "employer";
  rating: number | null;
  comment: string;
  error: string | null;
  pending: boolean;
  onOpen: () => void;
  onClose: () => void;
  onNotNow: () => void;
  onRate: (rating: number) => void;
  onComment: (comment: string) => void;
  onSubmit: () => void;
}

const QUESTION_ID = "feedback-card-question";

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

export function FeedbackCardView(p: FeedbackCardViewProps) {
  if (!p.open) {
    if (p.launcher === false) return null;
    return (
      <button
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
      data-testid="feedback-card"
      role="dialog"
      aria-labelledby={QUESTION_ID}
      onKeyDown={(e) => {
        if (e.key === "Escape") p.onClose();
      }}
      className={`fixed z-[19] max-h-[calc(100dvh-180px)] w-[min(320px,calc(100vw-32px))] overflow-y-auto border-[1.5px] border-ink bg-card p-4 font-body print:hidden ${CARD_PLACE[p.layout]}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p id={QUESTION_ID} className="pt-2.5 font-display text-[18px] leading-[1.3] font-semibold text-ink">
          How is Talentrah working for you?
        </p>
        <button type="button" aria-label="Close" onClick={p.onClose} className="-mt-1 -mr-1 inline-flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center text-ink-soft hover:text-rust">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>

      <form
        className="mt-2 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          p.onSubmit();
        }}
      >
        <fieldset className="m-0 flex justify-between border-0 p-0">
          <legend className="sr-only">Your rating, from 1 (very bad) to 5 (very good)</legend>
          {FACES.map((face, i) => (
            <label
              key={face.label}
              className={`relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center border-[1.5px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-rust ${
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

        <TextArea label="Anything to add? (optional)" value={p.comment} onChange={(e) => p.onComment(e.target.value)} limit={COMMENT_MAX} counterFrom={COMMENT_MAX - 200} />

        {p.error && (
          <p role="alert" className="text-[13px] leading-[1.5] text-rust">
            {p.error}
          </p>
        )}

        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={p.onNotNow} className={`${buttonClasses("text", "sm")} min-h-11`}>
            Not now
          </button>
          <button type="submit" disabled={p.rating === null || p.pending} className={`${buttonClasses("primary", "sm")} min-h-11 min-w-[96px]`}>
            {p.pending ? "Sending…" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
