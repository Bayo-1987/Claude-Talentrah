/**
 * FEEDBACK-WIDGET-1: what a person sees and does with the card: the third visit day, the small "Feedback" button, ✕, "Not now", a sent answer, a failed one, a double click,
 * the flag switched off, and two people on one browser. The controller is real; React's hooks, the pathname and the send action are the only fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, hooks, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/jobs", submit: vi.fn() }));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const { hooks: current } = await import("./support/hooks");
  return {
    ...real,
    useState: (i: unknown) => current.current!.useState(i),
    useRef: (i: unknown) => current.current!.useRef(i),
    useEffect: (f: () => void | (() => void), d?: unknown[]) => current.current!.useEffect(f, d),
  };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), usePathname: () => h.path }));
vi.mock("@/lib/feedback-card/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feedback-card/actions")>()),
  submitFeedbackCardAction: (...a: unknown[]) => h.submit(...a),
}));

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { FeedbackCardLazy } from "@/components/feedback-card/feedback-card-lazy";

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2027, 2, 1, 12).getTime();
const day = (n: number) => vi.setSystemTime(START + n * DAY);

let store: Map<string, string>;
let width: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  day(0);
  store = new Map();
  width = 1360;
  h.path = "/jobs";
  h.submit.mockReset();
  h.submit.mockResolvedValue({ ok: true });
  vi.stubGlobal("window", {
    get innerWidth() {
      return width;
    },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Props = { userId: string; layout: "seeker" | "employer" };

/** One page load: a fresh component instance over the same browser storage. */
async function load(props: Partial<Props> = {}) {
  const inst = new Inst();
  const full: Props = { userId: "user-a", layout: "seeker", ...props };
  let out = await settle(inst, FeedbackCard, full);
  const view = () => findByProp(out, "onSubmit");
  return {
    get out() {
      return out;
    },
    view: () => view()?.props as Record<string, unknown> | undefined,
    isOpen: () => view()?.props.open === true,
    /** Call a handler the view was given, then let the component settle. */
    async act(name: string, ...args: unknown[]) {
      (view()!.props[name] as (...a: unknown[]) => unknown)(...args);
      out = await settle(inst, FeedbackCard, full);
    },
    async rerender() {
      out = await settle(inst, FeedbackCard, full);
    },
  };
}

/** Three page loads on three days: the card opens on the third. */
async function thirdDay(props: Partial<Props> = {}) {
  day(0);
  await load(props);
  day(1);
  await load(props);
  day(2);
  return load(props);
}

describe("when it opens by itself", () => {
  it("not on the first or second visit day, on the third it does", async () => {
    expect((await load()).isOpen()).toBe(false);
    expect((await load()).isOpen()).toBe(false);
    day(1);
    expect((await load()).isOpen()).toBe(false);
    day(2);
    expect((await load()).isOpen()).toBe(true);
  });

  it("shown once, it does not open again on the next load, and does after 30 days", async () => {
    expect((await thirdDay()).isOpen()).toBe(true);
    day(3);
    expect((await load()).isOpen()).toBe(false);
    day(32);
    expect((await load()).isOpen()).toBe(true);
  });

  it("'Not now' closes it, and it comes back after 14 days, not 13", async () => {
    const card = await thirdDay();
    await card.act("onNotNow");
    expect(card.isOpen()).toBe(false);
    day(2 + 13);
    expect((await load()).isOpen()).toBe(false);
    day(2 + 14);
    expect((await load()).isOpen()).toBe(true);
  });

  it("✕ closes it for 30 days", async () => {
    const card = await thirdDay();
    await card.act("onClose");
    expect(card.isOpen()).toBe(false);
    day(2 + 29);
    expect((await load()).isOpen()).toBe(false);
  });

  it("on a denied page nothing is drawn; on the next allowed page it opens", async () => {
    h.path = "/jobs/8d1f6a52-0000-0000-0000-000000000001";
    const card = await thirdDay();
    expect(card.out).toBeNull();
    h.path = "/tracker";
    await card.rerender();
    expect(card.isOpen()).toBe(true);
  });

  it("an employer gets the visit-day trigger too", async () => {
    h.path = "/employer/jobs";
    expect((await thirdDay({ layout: "employer" })).isOpen()).toBe(true);
  });

  it("two people on one browser: the second starts from nothing and the first's state is untouched", async () => {
    const card = await thirdDay({ userId: "user-a" });
    await card.act("onNotNow");
    const before = new Map(store);
    expect((await load({ userId: "user-b" })).isOpen()).toBe(false);
    for (const [k, v] of before) expect(store.get(k)).toBe(v);
    expect([...store.keys()].every((k) => k.includes("user-a") || k.includes("user-b"))).toBe(true);
  });
});

describe("the small Feedback button", () => {
  it("opens the card on the first day", async () => {
    const card = await load();
    await card.act("onOpen");
    expect(card.isOpen()).toBe(true);
  });

  it("closing a card you opened yourself does not move the schedule", async () => {
    const card = await load();
    await card.act("onOpen");
    await card.act("onClose");
    await card.act("onOpen");
    await card.act("onNotNow");
    day(1);
    await load();
    day(2);
    expect((await load()).isOpen()).toBe(true);
  });
});

describe("sending", () => {
  async function filled() {
    const card = await load();
    await card.act("onOpen");
    await card.act("onRate", 4);
    await card.act("onComment", "The search is quick.");
    return card;
  }

  it("sends the rating, comment, page and device, then closes and holds off for 30 days", async () => {
    h.path = "/tracker";
    width = 390;
    const card = await filled();
    await card.act("onSubmit");
    expect(h.submit).toHaveBeenCalledExactlyOnceWith({ rating: 4, comment: "The search is quick.", route: "/tracker", device: "phone" });
    expect(card.isOpen()).toBe(false);
    day(1);
    await load();
    day(2);
    expect((await load()).isOpen()).toBe(false);
  });

  it("a wide window is a computer", async () => {
    const card = await filled();
    await card.act("onSubmit");
    expect(h.submit.mock.calls[0][0]).toMatchObject({ device: "computer" });
  });

  it("does nothing without a rating", async () => {
    const card = await load();
    await card.act("onOpen");
    await card.act("onSubmit");
    expect(h.submit).not.toHaveBeenCalled();
  });

  it.each([
    ["rate_limited", /few/i],
    ["failed", /couldn't save/i],
  ] as const)("%s: stays open, keeps what was typed, says so kindly", async (reason, words) => {
    h.submit.mockResolvedValue({ ok: false, reason });
    const card = await filled();
    await card.act("onSubmit");
    expect(card.isOpen()).toBe(true);
    expect(card.view()).toMatchObject({ rating: 4, comment: "The search is quick.", pending: false });
    expect(card.view()!.error).toMatch(words);
  });

  it("a send that throws is a failure like any other, and can be tried again", async () => {
    h.submit.mockRejectedValueOnce(new Error("offline"));
    const card = await filled();
    await card.act("onSubmit");
    expect(card.view()!.error).toMatch(/couldn't save/i);
    await card.act("onSubmit");
    expect(h.submit).toHaveBeenCalledTimes(2);
    expect(card.isOpen()).toBe(false);
  });

  it("a double click sends once", async () => {
    let release!: (v: unknown) => void;
    h.submit.mockReturnValue(new Promise((r) => (release = r)));
    const card = await filled();
    const submit = card.view()!.onSubmit as () => void;
    submit();
    submit();
    await card.rerender();
    (card.view()!.onSubmit as () => void)();
    expect(card.view()).toMatchObject({ pending: true });
    expect(h.submit).toHaveBeenCalledTimes(1);
    release({ ok: true });
    await card.rerender();
    expect(card.isOpen()).toBe(false);
  });
});

describe("the flag off", () => {
  it("renders nothing, loads nothing, stores nothing and asks nothing", async () => {
    const inst = new Inst();
    const props = { enabled: false, userId: "user-a", layout: "seeker" as const };
    let out: unknown;
    for (const d of [0, 1, 2, 3]) {
      day(d);
      out = await settle(inst, FeedbackCardLazy, props);
    }
    expect(out).toBeNull();
    expect(store.size).toBe(0);
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("the flag on mounts the card (the check above is not empty)", async () => {
    const out = (await settle(new Inst(), FeedbackCardLazy, { enabled: true, userId: "user-a", layout: "seeker" })) as { type: unknown } | null;
    expect(out?.type).toBe(FeedbackCard);
  });
});

void hooks;
