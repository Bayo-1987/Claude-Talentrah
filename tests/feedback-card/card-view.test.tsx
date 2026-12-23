/** FEEDBACK-WIDGET-1 and FEEDBACK-CARD-2: the card's markup: the invitation (step A), the question with five inline-SVG faces and an optional comment (step B), ✕, "Not now", and the small "Feedback" button. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedbackCardView, type FeedbackCardViewProps } from "@/components/feedback-card/feedback-card-view";

const noop = () => {};
const base: FeedbackCardViewProps = {
  open: true,
  step: "question",
  layout: "seeker",
  rating: null,
  comment: "",
  error: null,
  pending: false,
  onOpen: noop,
  onGive: noop,
  onFocusFrom: noop,
  onClose: noop,
  onNotNow: noop,
  onRate: noop,
  onComment: noop,
  onSubmit: noop,
};
const html = (p: Partial<FeedbackCardViewProps> = {}) => renderToStaticMarkup(<FeedbackCardView {...base} {...p} />);

describe("the open card", () => {
  it("is a labelled dialog that does not claim to be modal", () => {
    const out = html();
    const id = /aria-labelledby="([^"]+)"/.exec(out)?.[1];
    expect(out).toContain('role="dialog"');
    expect(out).not.toContain("aria-modal");
    expect(out).toContain(`id="${id}"`);
    expect(out).toContain("How is Talentrah working for you?");
  });

  it("offers five faces as radio buttons, each named and drawn with inline SVG, no emoji", () => {
    const out = html();
    expect(out.match(/type="radio"/g)).toHaveLength(5);
    for (let n = 1; n <= 5; n += 1) expect(out).toMatch(new RegExp(`aria-label="${n} of 5: [^"]+"`));
    expect(out.match(/<svg/g)!.length).toBeGreaterThanOrEqual(5);
    expect(out).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("marks the chosen face", () => {
    expect(html({ rating: 2 })).toMatch(/<input[^>]*checked=""[^>]*value="2"|<input[^>]*value="2"[^>]*checked=""/);
  });

  it("has an optional comment box capped at 1,000 characters", () => {
    expect(html()).toMatch(/<textarea[^>]*maxLength="1000"/i);
    expect(html()).toContain("optional");
  });

  it("Send waits for a rating, and is disabled while sending", () => {
    const send = (out: string) => /<button[^>]*type="submit"[^>]*>/.exec(out)![0];
    expect(send(html())).toContain(' disabled=""');
    expect(send(html({ rating: 3 }))).not.toContain(' disabled=""');
    expect(send(html({ rating: 3, pending: true }))).toContain(' disabled=""');
  });

  it("shows an error where a screen reader hears it, and keeps the comment", () => {
    const out = html({ rating: 3, comment: "keep me", error: "We couldn't save that just now." });
    expect(out).toMatch(/role="alert"[^>]*>We couldn&#x27;t save that just now\./);
    expect(out).toContain(">keep me</textarea>");
  });

  it("has ✕ and 'Not now', with 44px targets", () => {
    const out = html();
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain("Not now");
    for (const button of out.match(/<button[^>]*>/g)!) expect(button).toMatch(/min-h-11|min-h-\[44px\]/);
    expect(out.match(/<label[^>]*class="[^"]*min-h-11[^"]*min-w-11/g)).toHaveLength(5);
  });

  it("is rounded as the mockup (the owner's exception for this card), keeps its ink border, has no shadow and does not move for someone who asked for no motion", () => {
    for (const out of [html(), html({ step: "invite" })]) {
      const panel = /<div[^>]*data-testid="feedback-card"[^>]*>/.exec(out)![0];
      expect(panel).toMatch(/\brounded-\[14px\]/);
      expect(panel).toMatch(/border-\[1\.5px\] border-ink/);
      expect(out).not.toMatch(/shadow/);
      expect(out).not.toMatch(/(?<!motion-safe:)\b(animate-|transition(?!-colors))/);
    }
  });

  it("has a dotted header drawn in CSS only, with the title in the display serif, on both steps", () => {
    for (const out of [html(), html({ step: "invite" })]) {
      expect(out).toMatch(/radial-gradient\(/);
      expect(out).not.toMatch(/url\(|<img/);
      expect(out).toMatch(/<h2[^>]*class="[^"]*font-display[^"]*"[^>]*>Help shape Talentrah<\/h2>/);
    }
  });

  it("step A: a labelled, focusable dialog with the line, 'Not now', 'Give feedback' and ✕, every one a 44px target, and no form", () => {
    const out = html({ step: "invite" });
    const id = /aria-labelledby="([^"]+)"/.exec(out)?.[1];
    expect(out).toContain('role="dialog"');
    expect(out).toContain('tabindex="-1"');
    expect(out).toContain(`id="${id}"`);
    expect(out.match(/<button[^>]*type="button"/g)).toHaveLength(3);
    for (const button of out.match(/<button[^>]*>/g)!) expect(button).toMatch(/min-h-11|min-h-\[44px\]/);
    expect(out).toMatch(/>Give feedback<\/button>/);
    expect(out).not.toMatch(/<form|<textarea|type="radio"/);
  });

  it("does not draw the small button while open", () => {
    expect(html()).not.toContain('data-testid="feedback-launcher"');
  });
});

describe("the small button", () => {
  it("is all that is drawn when the card is closed", () => {
    const out = html({ open: false });
    expect(out).toContain('data-testid="feedback-launcher"');
    expect(out).toMatch(/>Feedback<\/button>/);
    expect(out).toMatch(/min-h-11/);
    expect(out).not.toContain('role="dialog"');
  });

  it("stays square: the rounding is the card's alone", () => {
    expect(html({ open: false })).not.toContain("rounded");
  });
});

describe("where it stands", () => {
  const card = (layout: "seeker" | "employer") => /<div[^>]*data-testid="feedback-card"[^>]*>/.exec(html({ layout }))![0];

  it("on a phone: bottom right, above the install strip", () => {
    expect(card("seeker")).toContain("var(--farah-strip-h,0px)");
    expect(card("employer")).toContain("var(--farah-strip-h,0px)");
    expect(card("seeker")).toMatch(/\bright-4\b/);
  });

  it("from 760px in the seeker shell: left of the 280px Farah column, inside the 1360px page", () => {
    expect(card("seeker")).toContain("min-[760px]:right-[calc(max(0px,(100vw-1360px)/2)+297px)]");
  });

  it("from 760px in the employer shell: the bottom right of its 1120px column", () => {
    expect(card("employer")).toContain("min-[760px]:right-[calc(max(0px,(100vw-1120px)/2)+16px)]");
  });

  it("never grows taller than the room above the install strip, so a short screen cannot push its top under the masthead", () => {
    for (const layout of ["seeker", "employer"] as const) expect(card(layout)).toContain("max-h-[calc(100dvh-180px-var(--farah-strip-h,0px))]");
  });

  it("is never printed", () => {
    for (const out of [html(), html({ open: false })]) expect(out).toContain("print:hidden");
  });
});
