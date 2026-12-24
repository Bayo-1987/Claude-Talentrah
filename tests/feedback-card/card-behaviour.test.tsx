/**
 * FEEDBACK-CARD-3: what a person sees and does with the card: it opens from the first visit and keeps opening until they act; "Not now" rests it 14 days, closing it or
 * answering 30; the small "Feedback" button; a sent answer, a failed one, a double click, the flag switched off, and two people on one browser. The controller is
 * real; React's hooks, the pathname and the send action are the only fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/jobs", submit: vi.fn() }));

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

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { FeedbackCardLazy } from "@/components/feedback-card/feedback-card-lazy";

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2027, 2, 1, 12).getTime();
const day = (n: number) => vi.setSystemTime(START + n * DAY);

let store: Map<string, string>;
let width: number;
let writable: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  day(0);
  store = new Map();
  width = 1360;
  writable = true;
  h.path = "/jobs";
  h.submit.mockReset();
  h.submit.mockResolvedValue({ ok: true });
  vi.stubGlobal("window", {
    get innerWidth() {
      return width;
    },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (!writable) throw new Error("quota");
        store.set(k, v);
      },
      removeItem: (k: string) => void store.delete(k),
    },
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

const nextAt = (userId = "user-a") => Number(store.get(`talentrah:feedback-card:${userId}:next-at`) ?? 0);
/** The person has already acted: the card is resting and the small button is there. */
const resting = () => store.set("talentrah:feedback-card:user-a:next-at", String(START + 100 * DAY));

describe("when it opens by itself", () => {
  it.each([
    ["seeker", "/tracker"],
    ["employer", "/employer/jobs"],
  ] as const)("on the first visit, for a signed-in %s", async (layout, path) => {
    h.path = path;
    expect((await load({ layout })).isOpen()).toBe(true);
  });

  it("being shown is not a rest: it opens again on every load, day after day, until the person acts", async () => {
    for (const n of [0, 0, 1, 5, 40]) {
      day(n);
      expect((await load()).isOpen(), `day ${n}`).toBe(true);
      expect(nextAt(), "nothing ahead of now").toBeLessThanOrEqual(Date.now());
    }
  });

  it("'Not now' closes it, and it comes back after 14 days, not 13", async () => {
    const card = await load();
    await card.act("onNotNow");
    expect(card.isOpen()).toBe(false);
    day(13);
    expect((await load()).isOpen()).toBe(false);
    day(14);
    expect((await load()).isOpen()).toBe(true);
  });

  it("✕ closes it for 30 days", async () => {
    const card = await load();
    await card.act("onClose");
    expect(card.isOpen()).toBe(false);
    day(29);
    expect((await load()).isOpen()).toBe(false);
    day(30);
    expect((await load()).isOpen()).toBe(true);
  });

  it.each([
    [
      "readable but not writable",
      (): void => {
        writable = false;
      },
    ],
    [
      "not there at all",
      (): void => {
        vi.stubGlobal("window", { innerWidth: 1360 });
      },
    ],
  ] as const)("storage %s: it never opens by itself, and the button still opens it", async (_n, breakStorage) => {
    breakStorage();
    for (const n of [0, 1, 2, 3]) {
      day(n);
      expect((await load()).isOpen()).toBe(false);
    }
    const card = await load();
    await card.act("onOpen");
    expect(card.isOpen()).toBe(true);
  });

  it("on a denied page nothing is drawn; on the next allowed page it opens", async () => {
    h.path = "/settings";
    const card = await load();
    expect(card.out).toBeNull();
    h.path = "/tracker";
    await card.rerender();
    expect(card.isOpen()).toBe(true);
  });

  it("two people on one browser: the second starts from nothing and the first's state is untouched", async () => {
    const card = await load({ userId: "user-a" });
    await card.act("onNotNow");
    const before = new Map(store);
    expect((await load({ userId: "user-b" })).isOpen()).toBe(true);
    for (const [k, v] of before) expect(store.get(k)).toBe(v);
    expect([...store.keys()].every((k) => k.includes("user-a") || k.includes("user-b"))).toBe(true);
  });

  it("drops the notes the retired triggers left in this browser", async () => {
    store.set("talentrah:feedback-card:user-a:visit-days", '["2027-1-1"]');
    store.set("talentrah:feedback-card:user-a:applied", "1");
    await load();
    expect([...store.keys()]).toEqual(["talentrah:feedback-card:user-a:next-at"]);
  });
});

describe("the small Feedback button", () => {
  it("opens the question while the card is resting", async () => {
    resting();
    const card = await load();
    expect(card.isOpen()).toBe(false);
    await card.act("onOpen");
    expect(card.isOpen()).toBe(true);
  });

  it.each([
    ["onClose", 30],
    ["onNotNow", 14],
  ] as const)("%s on a card opened from the button is the person acting: %s days", async (how, days) => {
    h.path = "/jobs/abc";
    width = 390;
    const card = await load();
    expect(card.isOpen(), "a phone does not open it on a job page").toBe(false);
    await card.act("onOpen");
    await card.act(how);
    expect(nextAt()).toBe(START + days * DAY);
  });

  it("'Not now' from the button never shortens a rest already running", async () => {
    resting();
    const card = await load();
    await card.act("onOpen");
    await card.act("onNotNow");
    expect(nextAt()).toBe(START + 100 * DAY);
  });
});

describe("sending", () => {
  async function filled() {
    const card = await load();
    await card.act("onGive");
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
    day(29);
    expect((await load()).isOpen()).toBe(false);
    day(30);
    expect((await load()).isOpen()).toBe(true);
  });

  it("a wide window is a computer", async () => {
    const card = await filled();
    await card.act("onSubmit");
    expect(h.submit.mock.calls[0][0]).toMatchObject({ device: "computer" });
  });

  it("does nothing without a rating", async () => {
    const card = await load();
    await card.act("onGive");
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
