"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isPhoneWidth } from "@/lib/farah/launcher-rules";
import { submitFeedbackCardAction } from "@/lib/feedback-card/actions";
import { coversPage, isTypingField, mayOpenByItself, opensOverPage } from "@/lib/feedback-card/placement";
import { feedbackCardAllowedFor } from "@/lib/feedback-card/routes";
import { canAutoOpen, canRemember, forgetRetiredNotes, markAnswered, markClosed, snooze, type CardStorage } from "@/lib/feedback-card/schedule";
import type { FeedbackCardResult } from "@/lib/feedback-card/types";
import { FeedbackCardView } from "./feedback-card-view";
import { feedbackButtonAllowedFor } from "@/lib/feedback-card/launcher";

/**
 * The feedback card's behaviour (FEEDBACK-WIDGET-1). Mounted once per signed-in shell (through feedback-card-lazy.tsx), only when the `feedback_card` flag is on.
 *
 * FEEDBACK-CARD-3: it opens by itself from the first visit and keeps opening until the person acts (schedule.ts): "Not now", ✕ or Escape, or an answer. Never on a page
 * in routes.ts's deny list, and only where placement.ts says it stands on nothing. A card that opened by itself is decided again on every page, so it does not follow
 * a person onto a page that would not have opened it. One the person has taken up ("Give feedback", or the small button) stays with them.
 * On the job listings on a phone it opens over whatever is there (placement.ts), and one that opened by itself steps aside while something is being typed into.
 * A card that opened by itself starts with an invitation and shows the question after "Give feedback"; the small button goes straight to the question. Which step it is on
 * is not stored. Focus: none is taken by a card opening itself; asking for the question moves it into the card; closing hands it back to the small button, or where that
 * is not drawn, to whatever had it before the card.
 * Where the small button is not drawn is launcher.ts's job (the job listings; the card still opens by itself there).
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

/** What has focus now, or null where there is no document to ask. */
function focused(): Element | null {
  return typeof document === "undefined" ? null : document.activeElement;
}

export function FeedbackCard({ userId, layout }: FeedbackCardProps) {
  const pathname = usePathname();
  const allowed = feedbackCardAllowedFor(pathname);
  // "page": it opened by itself, for the page in `openFor`. "person": they asked for it.
  const [openedBy, setOpenedBy] = useState<"page" | "person" | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [step, setStep] = useState<"invite" | "question">("question");
  const [typing, setTyping] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  // What the next render owes focus: into the card, or back out of it, and where it was before.
  const focus = useRef<{ enter: boolean; giveBack: boolean; before: HTMLElement | null }>({ enter: false, giveBack: false, before: null });
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  // Read by the page effect, which must not run again merely because the card opened or closed.
  const latest = useRef(openedBy);
  // A card that opened by itself shows only on the page it was decided for: on the next one it is away until that page has been judged.
  const open = openedBy === "person" || (openedBy === "page" && openFor === pathname && !typing);

  useEffect(() => {
    latest.current = openedBy;
  }, [openedBy]);

  useEffect(() => {
    const storage = browserStorage();
    forgetRetiredNotes(storage, userId);
    if (latest.current === "person") return;
    let live = true;
    // After the fonts, so that what is measured is where things will stay.
    void Promise.resolve(typeof document === "undefined" ? undefined : document.fonts?.ready).then(() => {
      if (!live || latest.current === "person") return;
      const now = Date.now();
      const may =
        feedbackCardAllowedFor(pathname) &&
        mayOpenByItself(pathname, window.innerWidth, typeof document === "undefined" ? undefined : document) &&
        canAutoOpen(storage, userId, now) &&
        canRemember(storage, userId, now);
      if (!may) {
        setOpenedBy(null);
        return;
      }
      // Already showing its invitation or nothing: either way it starts from the invitation.
      setStep("invite");
      setOpenFor(pathname);
      setOpenedBy("page");
    });
    return () => {
      live = false;
    };
  }, [pathname, userId]);

  // Drawn but not yet painted: one that opened by itself and would stand on something goes again, resting nothing.
  useLayoutEffect(() => {
    if (openedBy !== "page" || openFor !== pathname) return;
    if (coversPage(cardRef.current, pathname, window.innerWidth, typeof document === "undefined" ? undefined : document)) setOpenedBy(null);
  }, [openedBy, openFor, pathname]);

  // Before paint, so that it is never drawn over a field already in use. Any field, wherever it is: a phone's keyboard moves a card pinned to the bottom up the page.
  useLayoutEffect(() => {
    if (openedBy !== "page" || typeof document === "undefined" || !opensOverPage(pathname, window.innerWidth)) return;
    const see = (target: EventTarget | null) => setTyping(isTypingField(target, cardRef.current));
    const into = (event: FocusEvent) => see(event.target);
    const outOf = (event: FocusEvent) => see(event.relatedTarget);
    see(document.activeElement);
    document.addEventListener("focusin", into);
    document.addEventListener("focusout", outOf);
    return () => {
      document.removeEventListener("focusin", into);
      document.removeEventListener("focusout", outOf);
      setTyping(false);
    };
  }, [openedBy, pathname]);

  useEffect(() => {
    const owed = focus.current;
    if (openedBy !== null) {
      if (owed.enter && cardRef.current) {
        owed.enter = false;
        cardRef.current.focus();
      }
    } else if (owed.giveBack) {
      owed.giveBack = false;
      (launcherRef.current ?? (owed.before?.isConnected ? owed.before : null))?.focus();
      owed.before = null;
    }
  }, [openedBy, step]);

  /** Remembers an element outside the card as the place focus came from. */
  function cameFrom(from: EventTarget | null) {
    const element = from as HTMLElement | null;
    if (element && element !== document.body && !cardRef.current?.contains(element)) focus.current.before = element;
  }

  /** The person asked for the question: show it and take them to it. From here the card is theirs, and stays with them. */
  function ask() {
    cameFrom(focused());
    focus.current.enter = true;
    setStep("question");
    setOpenedBy("person");
    // At once, not at the next effect: a page decision waiting on the fonts must not take it from them.
    latest.current = "person";
  }

  function close() {
    const active = focused();
    // Hand focus back if the card is holding it. After the question, which took focus, "nothing is holding it" counts too: a Send button that has just been disabled leaves it there.
    focus.current.giveBack = Boolean(cardRef.current?.contains(active)) || (step === "question" && (typeof document !== "undefined" && (active === null || active === document.body)));
    setOpenedBy(null);
    latest.current = null;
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
      open={open}
      step={step}
      cardRef={cardRef}
      launcherRef={launcherRef}
      launcher={feedbackButtonAllowedFor(pathname)}
      layout={layout}
      rating={rating}
      comment={comment}
      error={error}
      pending={pending}
      onOpen={ask}
      onGive={ask}
      onFocusFrom={cameFrom}
      onClose={() => {
        markClosed(browserStorage(), userId, Date.now());
        close();
      }}
      onNotNow={() => {
        snooze(browserStorage(), userId, Date.now());
        close();
      }}
      onRate={setRating}
      onComment={setComment}
      onSubmit={() => void submit()}
    />
  );
}
