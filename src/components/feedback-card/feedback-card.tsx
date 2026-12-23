"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isPhoneWidth } from "@/lib/farah/launcher-rules";
import { submitFeedbackCardAction } from "@/lib/feedback-card/actions";
import { feedbackCardAllowedFor } from "@/lib/feedback-card/routes";
import { canAutoOpen, markAnswered, markShown, recordVisit, snooze, visitDaysReached, type CardStorage } from "@/lib/feedback-card/schedule";
import type { FeedbackCardResult } from "@/lib/feedback-card/types";
import { FeedbackCardView } from "./feedback-card-view";

/**
 * The feedback card's behaviour (FEEDBACK-WIDGET-1). Mounted once per signed-in shell (through feedback-card-lazy.tsx), only when the `feedback_card` flag is on.
 *
 * It opens by itself on the third distinct visit day (schedule.ts), never on a page in routes.ts's deny list, and can be opened at any time with the small button.
 * ✕, "Not now" and the schedule: closing a card that opened by itself counts ("Not now" brings it back sooner); closing one you opened yourself changes nothing.
 */
export interface FeedbackCardProps {
  userId: string;
  layout: "seeker" | "employer";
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

export function FeedbackCard({ userId, layout }: FeedbackCardProps) {
  const pathname = usePathname();
  const allowed = feedbackCardAllowedFor(pathname);
  const [openedBy, setOpenedBy] = useState<"schedule" | "person" | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    const storage = browserStorage();
    const now = new Date();
    recordVisit(storage, userId, now);
    if (!allowed || openedBy !== null) return;
    // Remembered BEFORE it opens: a card that could not record that it was shown would be shown on every page.
    if (visitDaysReached(storage, userId) && canAutoOpen(storage, userId, now.getTime()) && markShown(storage, userId, now.getTime())) queueMicrotask(() => setOpenedBy("schedule"));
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
