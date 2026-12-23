"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isPhoneWidth } from "@/lib/farah/launcher-rules";
import { submitFeedbackCardAction } from "@/lib/feedback-card/actions";
import { checkFirstApplyAction } from "@/lib/feedback-card/first-apply";
import { feedbackCardAllowedFor } from "@/lib/feedback-card/routes";
import { applyRecorded, canAutoOpen, markAnswered, markShown, recordApply, recordVisit, snooze, visitDaysReached, type CardStorage } from "@/lib/feedback-card/schedule";
import type { FeedbackCardResult } from "@/lib/feedback-card/types";
import { FeedbackCardView } from "./feedback-card-view";
import { feedbackButtonAllowedFor } from "@/lib/feedback-card/launcher";

/**
 * The feedback card's behaviour (FEEDBACK-WIDGET-1). Mounted once per signed-in shell (through feedback-card-lazy.tsx), only when the `feedback_card` flag is on.
 *
 * It opens by itself on the third distinct visit day or after a job seeker's first apply, whichever comes first (schedule.ts), never on a page in routes.ts's deny
 * list, and can be opened at any time with the small button. The apply is not reported by any apply button: the card asks the server (first-apply.ts) after each page,
 * until the answer is yes. An apply that leaves the person on the same page is therefore picked up on their next one.
 * ✕, "Not now" and the schedule: closing a card that opened by itself counts ("Not now" brings it back sooner); closing one you opened yourself changes nothing.
 * The one exception to "the small button" is the job listings, where it is not drawn (launcher.ts); the card still opens by itself there.
 */
export interface FeedbackCardProps {
  userId: string;
  layout: "seeker" | "employer";
  /** Job seekers only: whether to ask if they have applied. */
  askApply?: boolean;
}

const ERRORS: Record<Extract<FeedbackCardResult, { ok: false }>["reason"], string> = {
  rate_limited: "You've sent a few today already. Your words are still here: try again tomorrow.",
  failed: "We couldn't save that just now. Your words are still here: try again in a moment.",
};

/** localStorage, or null where reading the property itself throws (a sandboxed frame, blocked site data). */
function browserStorage(): CardStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function FeedbackCard({ userId, layout, askApply = false }: FeedbackCardProps) {
  const pathname = usePathname();
  const allowed = feedbackCardAllowedFor(pathname);
  const [openedBy, setOpenedBy] = useState<"schedule" | "person" | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const asking = useRef(false);
  // For an answer that arrives later: the page the person is on by then, and whether they have opened the card themselves.
  const latest = useRef({ pathname, open: false });

  useEffect(() => {
    latest.current = { pathname, open: openedBy !== null };
  }, [pathname, openedBy]);

  /** Opens it for the schedule, if the page allows one and the cap does. Remembered BEFORE it opens: a card that could not record that it was shown would be shown on every page. */
  function openBySchedule(path: string) {
    const storage = browserStorage();
    const now = Date.now();
    if (latest.current.open || !feedbackCardAllowedFor(path)) return;
    if (canAutoOpen(storage, userId, now) && markShown(storage, userId, now)) queueMicrotask(() => setOpenedBy("schedule"));
  }

  useEffect(() => {
    const storage = browserStorage();
    recordVisit(storage, userId, new Date());
    if (visitDaysReached(storage, userId) || applyRecorded(storage, userId)) {
      openBySchedule(pathname);
      return;
    }
    if (!askApply || asking.current || !canAutoOpen(storage, userId, Date.now())) return;
    asking.current = true;
    startTransition(async () => {
      try {
        if ((await checkFirstApplyAction()).applied) {
          recordApply(browserStorage(), userId);
          openBySchedule(latest.current.pathname);
        }
      } catch {
        // Nothing to tell the person: it is asked again on their next page.
      } finally {
        asking.current = false;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once per page: opening or closing the card must not decide again.
  }, [pathname, userId]);

  function close() {
    setOpenedBy(null);
    setError(null);
  }

  async function submit() {
    // A ref, not the state: a second click lands before React has re-rendered with `pending` true.
    if (sending.current || rating === null) return;
    sending.current = true;
    setPending(true);
    setError(null);
    let result: FeedbackCardResult;
    try {
      result = await submitFeedbackCardAction({ rating, comment, route: pathname, device: isPhoneWidth(window.innerWidth) ? "phone" : "computer" });
    } catch {
      result = { ok: false, reason: "failed" };
    }
    sending.current = false;
    setPending(false);
    if (!result.ok) {
      setError(ERRORS[result.reason]);
      return;
    }
    markAnswered(browserStorage(), userId, Date.now());
    setRating(null);
    setComment("");
    close();
  }

  if (!allowed) return null;

  return (
    <FeedbackCardView
      open={openedBy !== null}
      launcher={feedbackButtonAllowedFor(pathname)}
      layout={layout}
      rating={rating}
      comment={comment}
      error={error}
      pending={pending}
      onOpen={() => setOpenedBy("person")}
      onClose={close}
      onNotNow={() => {
        if (openedBy === "schedule") snooze(browserStorage(), userId, Date.now());
        close();
      }}
      onRate={setRating}
      onComment={setComment}
      onSubmit={() => void submit()}
    />
  );
}
