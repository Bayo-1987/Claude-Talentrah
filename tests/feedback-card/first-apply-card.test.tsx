/**
 * FEEDBACK-WIDGET-1, the first-apply trigger as the card sees it: when it asks, what it does with the answer, and what it keeps. The controller is real; React's hooks,
 * the pathname and the two server actions are the only fakes. Whether the answer is right is first-apply-paths.test.ts's job.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/jobs", submit: vi.fn(), check: vi.fn() }));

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
vi.mock("@/lib/feedback-card/first-apply", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feedback-card/first-apply")>()),
  checkFirstApplyAction: () => h.check(),
}));

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { storageKey } from "@/lib/feedback-card/schedule";

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2027, 2, 1, 12).getTime();
const day = (n: number) => vi.setSystemTime(START + n * DAY);

let store: Map<string, string>;
let storageBlocked: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  day(0);
  store = new Map();
  storageBlocked = false;
  h.path = "/jobs";
  h.submit.mockReset();
  h.check.mockReset();
  h.check.mockResolvedValue({ applied: false });
  vi.stubGlobal("window", {
    innerWidth: 1360,
    get localStorage() {
      if (storageBlocked) throw new Error("blocked");
      return { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Props = { userId: string; layout: "seeker" | "employer"; askApply?: boolean };

/** One page load: a fresh component instance over the same browser storage. `go` is a client-side navigation within it. */
async function load(props: Partial<Props> = {}) {
  const inst = new Inst();
  const full: Props = { userId: "user-a", layout: "seeker", askApply: true, ...props };
  let out = await settle(inst, FeedbackCard, full);
  const view = () => findByProp(out, "onSubmit")?.props as Record<string, unknown> | undefined;
  return {
    isOpen: () => view()?.open === true,
    async act(name: string) {
      (view()![name] as () => unknown)();
      out = await settle(inst, FeedbackCard, full);
    },
    async go(path: string) {
      h.path = path;
      out = await settle(inst, FeedbackCard, full);
    },
    async rerender() {
      out = await settle(inst, FeedbackCard, full);
    },
  };
}

const key = (name: "visit-days" | "next-at" | "applied", userId = "user-a") => storageKey(userId, name);

describe("asking", () => {
  it("asks after the page has loaded, once per page, and stays closed on a no", async () => {
    const card = await load();
    expect(h.check).toHaveBeenCalledTimes(1);
    await card.rerender();
    expect(h.check).toHaveBeenCalledTimes(1);
    await card.go("/tracker");
    expect(h.check).toHaveBeenCalledTimes(2);
    expect(card.isOpen()).toBe(false);
  });

  it("never asks for an employer account", async () => {
    const card = await load({ layout: "employer", askApply: false });
    await card.go("/employer/analytics");
    expect(h.check).not.toHaveBeenCalled();
  });

  it("does not ask while the 30-day cap or a snooze is running, and asks again afterwards", async () => {
    store.set(key("next-at"), String(START + 5 * DAY));
    await load();
    expect(h.check).not.toHaveBeenCalled();
    day(5);
    await load();
    expect(h.check).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the visit days already open the card", async () => {
    store.set(key("visit-days"), JSON.stringify(["2027-1-1", "2027-1-2"]));
    const card = await load();
    expect(card.isOpen()).toBe(true);
    expect(h.check).not.toHaveBeenCalled();
  });

  it("does not ask when storage is blocked: the answer could not be kept", async () => {
    storageBlocked = true;
    const card = await load();
    expect(card.isOpen()).toBe(false);
    expect(h.check).not.toHaveBeenCalled();
  });

  it("one question in flight at a time", async () => {
    let answer!: (v: { applied: boolean }) => void;
    h.check.mockImplementation(() => new Promise((r) => (answer = r)));
    const card = await load();
    await card.go("/tracker");
    await card.go("/jobs");
    expect(h.check).toHaveBeenCalledTimes(1);
    answer({ applied: false });
    await card.rerender();
    await card.go("/tracker");
    expect(h.check).toHaveBeenCalledTimes(2);
  });

  it("a check that fails does nothing, and is asked again on the next page", async () => {
    h.check.mockRejectedValue(new Error("offline"));
    const card = await load();
    expect(card.isOpen()).toBe(false);
    expect([...store.keys()].sort()).toEqual([key("visit-days")]);
    await card.go("/tracker");
    expect(h.check).toHaveBeenCalledTimes(2);
  });
});

describe("a yes", () => {
  it("opens the card, remembers the apply and the 30 days under this person's keys, and asks no more", async () => {
    h.check.mockResolvedValue({ applied: true });
    const card = await load();
    expect(card.isOpen()).toBe(true);
    expect(store.get(key("applied"))).toBe("1");
    expect(store.get(key("next-at"))).toBe(String(START + 30 * DAY));
    await card.go("/tracker");
    expect(h.check).toHaveBeenCalledTimes(1);
  });

  it("an apply made from the feed card waits for the next page", async () => {
    const card = await load();
    h.check.mockResolvedValue({ applied: true }); // the person applies: the feed card does not change the path
    await card.rerender();
    expect(card.isOpen()).toBe(false);
    await card.go("/tracker");
    expect(card.isOpen()).toBe(true);
  });

  it("is never shown on a job's own page: it waits for the next allowed one, without asking again", async () => {
    h.check.mockResolvedValue({ applied: true });
    h.path = "/jobs/3f2b8c1a-9d4e-4f6a-8b2c-1d3e5f7a9b0c";
    const card = await load();
    expect(card.isOpen()).toBe(false);
    expect(store.get(key("applied"))).toBe("1");
    expect(store.has(key("next-at"))).toBe(false);
    await card.go("/jobs");
    expect(card.isOpen()).toBe(true);
    expect(h.check).toHaveBeenCalledTimes(1);
  });

  it("an answer that lands after the person has moved to a page without the card does not open it there", async () => {
    let answer!: (v: { applied: boolean }) => void;
    h.check.mockImplementation(() => new Promise((r) => (answer = r)));
    const card = await load();
    await card.go("/settings");
    answer({ applied: true });
    await card.rerender();
    expect(card.isOpen()).toBe(false);
    expect(store.has(key("next-at"))).toBe(false);
    await card.go("/jobs");
    expect(card.isOpen()).toBe(true);
  });

  it("an answer that lands after the person opened the card themselves does not start the 30 days", async () => {
    let answer!: (v: { applied: boolean }) => void;
    h.check.mockImplementation(() => new Promise((r) => (answer = r)));
    const card = await load();
    await card.act("onOpen");
    answer({ applied: true });
    await card.rerender();
    expect(card.isOpen()).toBe(true);
    expect(store.has(key("next-at"))).toBe(false);
  });

  it('"Not now" on a card opened by an apply brings it back after 14 days', async () => {
    h.check.mockResolvedValue({ applied: true });
    const card = await load();
    await card.act("onNotNow");
    expect(store.get(key("next-at"))).toBe(String(START + 14 * DAY));
    day(14);
    expect((await load()).isOpen()).toBe(true);
  });

  it("belongs to one person: the next one in the same browser is asked for themselves", async () => {
    h.check.mockResolvedValueOnce({ applied: true });
    expect((await load()).isOpen()).toBe(true);
    const second = await load({ userId: "user-b" });
    expect(second.isOpen()).toBe(false);
    expect(h.check).toHaveBeenCalledTimes(2);
    expect(store.has(key("applied", "user-b"))).toBe(false);
  });
});
