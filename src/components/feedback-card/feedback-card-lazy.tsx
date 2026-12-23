"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { FeedbackCardProps } from "./feedback-card";

/**
 * The feedback card, imported after the page has mounted and only when the `feedback_card` flag is on (the shell reads it on the server and passes it here). With the
 * flag off this renders nothing, loads nothing, stores nothing and calls nothing. Not `next/dynamic(..., { ssr: false })`, for the reason
 * components/pwa/install-strip-lazy.tsx gives: it would throw away the page's server HTML.
 */
export function FeedbackCardLazy({ enabled, ...props }: FeedbackCardProps & { enabled: boolean }) {
  const [Card, setCard] = useState<ComponentType<FeedbackCardProps> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    import("./feedback-card").then((m) => {
      if (live) setCard(() => m.FeedbackCard);
    });
    return () => {
      live = false;
    };
  }, [enabled]);

  return enabled && Card ? <Card {...props} /> : null;
}
