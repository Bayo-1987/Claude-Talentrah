/**
 * FEEDBACK-CARD-2: a card that opens by itself first invites (step A) and asks the question only after "Give feedback" (step B); the small button opens B directly.
 * FEEDBACK-CARD-3: it opens from the first visit; being shown rests nothing; the small button is there while it rests.
 * Covered: the two steps, what "Not now", ✕ and Escape store from each, where focus goes, and that step A takes none. The controller and the view are real; React's
 * hooks, the pathname, the send action, window and document are the only fakes, and the two elements the card focuses stand in as objects on its refs.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/tracker", submit: vi.fn() }));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const { hooks: current } = await import("./support/hooks");
  return {
    ...real,
    useState: (i: unknown) => current.current!.useState(i),
    useRef: (i: unknown) => current.current!.useRef(i),
    useEffect: (f: () => void | (() => void), d?: unknown[]) => current.current!.useEffect(f, d),
    useLayoutEffect: (f: () => void | (() => void), d?: unknown[]) => current.current!.useEffect(f, d),
  };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), usePathname: () => h.path }));
vi.mock("@/lib/feedback-card/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feedback-card/actions")>()),
  submitFeedbackCardAction: (...a: unknown[]) => h.submit(...a),
}));
// The hook fakes above would reach the comment box's own hooks when a step is rendered to markup; what it does is card-view.test.tsx's job.
vi.mock("@/components/ui/text-area", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/text-area")>()),
  TextArea: ({ label }: { label: string }) => <textarea aria-label={label} />,
}));

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { FeedbackCardView } from "@/components/feedback-card/feedback-card-view";
import { storageKey } from "@/lib/feedback-card/schedule";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2027, 2, 3, 12).getTime();

/** A stand-in element: it records being focused, and knows whether something is inside it. */
function element(name: string, inside: unknown[] = []) {
  const el = {
    name,
    isConnected: true,
    contains: (other: unknown) => other === el || inside.includes(other),
    focus: vi.fn(() => {
      doc.activeElement = el;
    }),
  };
  return el;
}

const body = { name: "body" };
// The listeners are the job listings' watch for typing; nothing here sends a focus event.
const doc = { activeElement: body as unknown, body, addEventListener: () => {}, removeEventListener: () => {} };
let store: Map<string, string>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  store = new Map();
  h.path = "/tracker";
  h.submit.mockReset();
  h.submit.mockResolvedValue({ ok: true });
  doc.activeElement = body;
  vi.stubGlobal("window", { innerWidth: 1360, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  vi.stubGlobal("document", doc);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Ref = { current: unknown };
type Props = { userId: string; layout: "seeker" | "employer" };

/** A page load. On its own the card opens by itself; `resting`: the person acted earlier, so only the button is there. */
async function load({ resting = false, path = "/tracker" } = {}) {
  h.path = path;
  if (resting) store.set(storageKey("user-a", "next-at"), String(NOW + DAY));
  const inst = new Inst();
  const props: Props = { userId: "user-a", layout: "seeker" };
  let out = await settle(inst, FeedbackCard, props);
  const view = () => findByProp(out, "onSubmit")!.props as Record<string, unknown>;
  const rerender = async () => {
    out = await settle(inst, FeedbackCard, props);
  };
  return {
    view,
    rerender,
    html: () => renderToStaticMarkup(out as ReactElement),
    ref: (name: "cardRef" | "launcherRef") => view()[name] as Ref,
    async act(name: string, ...args: unknown[]) {
      (view()[name] as (...a: unknown[]) => unknown)(...args);
      await rerender();
    },
  };
}

const isInvite = (html: string) => html.includes("Give feedback") && !html.includes('type="radio"') && !html.includes("<textarea");
const isQuestion = (html: string) => html.includes("How is Talentrah working for you?") && html.includes('type="radio"') && html.includes("<textarea") && !html.includes("Give feedback");
const nextAt = () => Number(store.get(storageKey("user-a", "next-at")) ?? 0);

describe("the two steps", () => {
  it("opening by itself shows step A: title, one line, 'Not now', 'Give feedback' and ✕, and no question yet", async () => {
    const html = (await load()).html();
    expect(isInvite(html)).toBe(true);
    for (const words of ["Help shape Talentrah", "Tell us how it&#x27;s working for you. It takes under a minute.", "Not now", 'aria-label="Close"']) expect(html).toContain(words);
    expect(html).not.toContain("How is Talentrah working for you?");
  });

  it("'Give feedback' turns it into step B, same title, Send waiting for a face", async () => {
    const card = await load();
    await card.act("onGive");
    const html = card.html();
    expect(isQuestion(html)).toBe(true);
    expect(html).toContain("Help shape Talentrah");
    expect(/<button[^>]*type="submit"[^>]*>/.exec(html)![0]).toContain('disabled=""');
    await card.act("onRate", 3);
    expect(/<button[^>]*type="submit"[^>]*>/.exec(card.html())![0]).not.toContain('disabled=""');
  });

  it("the small button opens step B directly", async () => {
    const card = await load({ resting: true });
    await card.act("onOpen");
    expect(isQuestion(card.html())).toBe(true);
  });

  it("the step is not stored: only when the card may next appear", async () => {
    const card = await load();
    await card.act("onGive");
    expect([...store.keys()]).toEqual([storageKey("user-a", "next-at")]);
  });

  it("after closing step B, the next opening by itself starts at A again", async () => {
    const card = await load();
    await card.act("onGive");
    await card.act("onClose");
    vi.setSystemTime(NOW + 30 * DAY);
    expect(isInvite((await load()).html())).toBe(true);
  });
});

describe("'Not now', ✕ and Escape, from both steps", () => {
  async function at(step: "A" | "B") {
    const card = await load();
    expect(nextAt(), "shown, not resting").toBeLessThanOrEqual(NOW);
    if (step === "B") await card.act("onGive");
    return card;
  }

  it.each(["A", "B"] as const)("step %s: 'Not now' on a card that opened by itself brings it back in 14 days", async (step) => {
    const card = await at(step);
    await card.act("onNotNow");
    expect(nextAt()).toBe(NOW + 14 * DAY);
    expect(card.html()).toContain('data-testid="feedback-launcher"');
  });

  it.each(["A", "B"] as const)("step %s: ✕ leaves it for 30 days", async (step) => {
    const card = await at(step);
    await card.act("onClose");
    expect(nextAt()).toBe(NOW + 30 * DAY);
    expect(card.html()).not.toContain('role="dialog"');
  });

  it.each(["A", "B"] as const)("step %s: Escape does what ✕ does, and no other key does", async (step) => {
    const card = await at(step);
    const root = findByProp(FeedbackCardView(card.view() as unknown as Parameters<typeof FeedbackCardView>[0]), "onKeyDown")!;
    (root.props.onKeyDown as (e: { key: string }) => void)({ key: "Enter" });
    await card.rerender();
    expect(card.html()).toContain('role="dialog"');
    (root.props.onKeyDown as (e: { key: string }) => void)({ key: "Escape" });
    await card.rerender();
    expect(card.html()).not.toContain('role="dialog"');
    expect(nextAt()).toBe(NOW + 30 * DAY);
  });

  it("on a card opened from the button, 'Not now' rests it too", async () => {
    const card = await load({ path: "/jobs/abc" });
    await card.act("onOpen");
    await card.act("onNotNow");
    expect(nextAt()).toBeGreaterThanOrEqual(NOW + 14 * DAY);
  });
});

describe("focus", () => {
  it("is not taken when the card opens by itself", async () => {
    const card = await load();
    const panel = element("card");
    card.ref("cardRef").current = panel;
    await card.rerender();
    expect(panel.focus).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(body);
  });

  it("moves into step B on 'Give feedback', once", async () => {
    const card = await load();
    const panel = element("card");
    card.ref("cardRef").current = panel;
    await card.act("onGive");
    await card.act("onRate", 2);
    expect(panel.focus).toHaveBeenCalledTimes(1);
  });

  it("moves into step B from the small button", async () => {
    const card = await load({ resting: true });
    const panel = element("card");
    card.ref("cardRef").current = panel;
    await card.act("onOpen");
    expect(panel.focus).toHaveBeenCalledTimes(1);
  });

  it.each(["onClose", "onNotNow"])("%s on step B returns it to the Feedback button", async (how) => {
    const card = await load({ resting: true });
    const panel = element("card");
    const button = element("launcher");
    card.ref("cardRef").current = panel;
    card.ref("launcherRef").current = button;
    await card.act("onOpen");
    await card.act(how);
    expect(button.focus).toHaveBeenCalledTimes(1);
  });

  it("a sent answer returns it too, also when the disabled Send button had dropped it", async () => {
    const card = await load({ resting: true });
    const button = element("launcher");
    card.ref("cardRef").current = element("card");
    card.ref("launcherRef").current = button;
    await card.act("onOpen");
    await card.act("onRate", 5);
    doc.activeElement = body;
    await card.act("onSubmit");
    expect(button.focus).toHaveBeenCalledTimes(1);
  });

  it.each(["onClose", "onNotNow"])("%s on step A, with focus inside it, returns it to the Feedback button", async (how) => {
    const card = await load();
    const inner = { name: "a control in the card" };
    const button = element("launcher");
    card.ref("cardRef").current = element("card", [inner]);
    card.ref("launcherRef").current = button;
    doc.activeElement = inner;
    await card.act(how);
    expect(button.focus).toHaveBeenCalledTimes(1);
  });

  it.each(["onClose", "onNotNow"])("%s on step A leaves focus alone when the card never had it", async (how) => {
    const card = await load();
    const field = element("a field on the page");
    const button = element("launcher");
    card.ref("cardRef").current = element("card");
    card.ref("launcherRef").current = button;
    doc.activeElement = field;
    await card.act(how);
    expect(button.focus).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(field);
  });

  it("where no button is drawn (the job listings), it goes back to what had it before the card", async () => {
    const card = await load({ path: "/jobs" });
    const link = element("a link on the page");
    const give = { name: "Give feedback" };
    card.ref("cardRef").current = element("card", [give]);
    // Tabbing from a link into the card: the card hears where focus came from. (Not from a field: the card is away while one has focus.)
    await card.act("onFocusFrom", link);
    doc.activeElement = give;
    await card.act("onGive");
    await card.act("onFocusFrom", give);
    await card.act("onClose");
    expect(card.html()).not.toContain('data-testid="feedback-launcher"');
    expect(link.focus).toHaveBeenCalledTimes(1);
  });

  it("where no button is drawn and that element has gone, nothing is focused", async () => {
    const card = await load({ path: "/jobs" });
    const gone = element("removed");
    const give = { name: "Give feedback" };
    card.ref("cardRef").current = element("card", [give]);
    await card.act("onFocusFrom", gone);
    gone.isConnected = false;
    doc.activeElement = give;
    await card.act("onClose");
    expect(gone.focus).not.toHaveBeenCalled();
  });
});
