/** Shapes shared by the card and its server action. Kept out of actions.ts: a "use server" module exports only async functions. */
export const COMMENT_MAX = 1000;
export type DeviceClass = "phone" | "computer";
export interface FeedbackCardInput {
  rating: number;
  comment: string;
  route: string;
  device: DeviceClass;
}
export type FeedbackCardResult = { ok: true } | { ok: false; reason: "rate_limited" | "failed" };
