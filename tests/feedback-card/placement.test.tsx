/**
 * FEEDBACK-CARD-3: where the card may open BY ITSELF. On a job's own page it opens only where the Farah column shows, and never on top of Apply or Save; on a phone only the
 * button is there. Never over a dialog, or over a form with something to type into, except on the job listings, where it opens whatever is there and steps aside for typing. The rules are tested on their own with a stand-in document, then through the card:
 * the controller and view are real; React's hooks, the pathname and (in some cases) the measurement are the only fakes. The browser proof is in e2e/feedback-card-opening.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/tracker", covers: vi.fn() }));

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
vi.mock("@/lib/feedback-card/placement", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/feedback-card/placement")>();
  return { ...real, coversPage: (...a: Parameters<typeof real.coversPage>) => h.covers(real.coversPage, ...a) };
});

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { APPLY_OR_SAVE, coversPage, DIALOGS, isTypingField, mayOpenByItself } from "@/lib/feedback-card/placement";
import { storageKey } from "@/lib/feedback-card/schedule";

type Rect = { left: number; top: number; right: number; bottom: number };
const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height });

/** A stand-in element: a rectangle (none when it is not rendered), what it contains, and whether it has a field to type into. */
function node(at: Rect | null, { inside = [] as unknown[], field = false, visible = true } = {}) {
  const el = {
    getBoundingClientRect: () => at ?? rect(0, 0, 0, 0),
    getClientRects: () => (at ? [at] : []),
    checkVisibility: () => visible,
    contains: (other: unknown) => other === el || inside.includes(other),
    querySelector: () => (field ? {} : null),
  };
  return el;
}

type Page = { dialogs?: unknown[]; controls?: unknown[]; forms?: unknown[] };
function documentOf(page: Page): Document {
  const lists: Record<string, unknown[]> = { [DIALOGS]: page.dialogs ?? [], [APPLY_OR_SAVE]: page.controls ?? [], form: page.forms ?? [] };
  return { querySelectorAll: (selector: string) => lists[selector] ?? [], activeElement: null, body: {} } as unknown as Document;
}

const CARD = node(rect(740, 480, 320, 300)) as unknown as Element;
/** Save, clear of the card. */
const SAVE = node(rect(40, 500, 90, 40));
const JOB = "/jobs/8d1f6a52-0000-0000-0000-000000000001";

// The real measurement, unless a test through the card says otherwise.
beforeEach(() => {
  h.covers.mockReset();
  h.covers.mockImplementation((real: (...a: unknown[]) => boolean, ...args: unknown[]) => real(...args));
});

describe("may it open by itself at all", () => {
  it("on a job's own page: from 760px, where the Farah column shows; not below", () => {
    const doc = documentOf({ controls: [SAVE] });
    for (const width of [760, 1024, 1360]) expect(mayOpenByItself(JOB, width, doc), `${width}`).toBe(true);
    for (const width of [320, 375, 759]) expect(mayOpenByItself(JOB, width, doc), `${width}`).toBe(false);
  });

  it("on a job's own page with neither Apply nor Save to measure, or none drawn: no", () => {
    expect(mayOpenByItself(JOB, 1360, documentOf({}))).toBe(false);
    expect(mayOpenByItself(JOB, 1360, documentOf({ controls: [node(null)] }))).toBe(false);
  });

  it("any other allowed page: at any width", () => {
    for (const width of [320, 1360]) expect(mayOpenByItself("/tracker", width, documentOf({}))).toBe(true);
    expect(mayOpenByItself("/jobs", 375, documentOf({}))).toBe(true);
  });

  it("never while a dialog is open; a dialog that is not drawn does not count", () => {
    expect(mayOpenByItself("/tracker", 1360, documentOf({ dialogs: [node(rect(10, 10, 100, 100))] }))).toBe(false);
    expect(mayOpenByItself(JOB, 1360, documentOf({ controls: [SAVE], dialogs: [node(rect(10, 10, 100, 100))] }))).toBe(false);
    for (const hidden of [node(null), node(rect(10, 10, 100, 100), { visible: false })]) expect(mayOpenByItself("/tracker", 1360, documentOf({ dialogs: [hidden] }))).toBe(true);
  });
});

describe("would the card, as drawn, stand on something", () => {
  it("on a job's own page: Apply or Save", () => {
    expect(coversPage(CARD, JOB, documentOf({ controls: [node(rect(760, 500, 90, 40))] }))).toBe(true);
    expect(coversPage(CARD, JOB, documentOf({ controls: [node(rect(40, 500, 90, 40)), node(rect(140, 500, 90, 40))] }))).toBe(false);
    expect(coversPage(CARD, JOB, documentOf({ controls: [node(rect(760, 780, 90, 40))] })), "touching is not covering").toBe(false);
  });

  it("on any page: a form with something to type into", () => {
    for (const path of [JOB, "/tracker"]) expect(coversPage(CARD, path, documentOf({ forms: [node(rect(700, 600, 200, 100), { field: true })] })), path).toBe(true);
    expect(coversPage(CARD, "/tracker", documentOf({ forms: [node(rect(40, 100, 200, 100), { field: true })] }))).toBe(false);
  });

  it("not a form that is only a button (Save, Apply on a job card), and not the card's own form", () => {
    expect(coversPage(CARD, "/tracker", documentOf({ forms: [node(rect(760, 500, 90, 40))] }))).toBe(false);
    const own = node(rect(750, 560, 300, 200), { field: true });
    const card = node(rect(740, 480, 320, 300), { inside: [own] }) as unknown as Element;
    expect(coversPage(card, "/tracker", documentOf({ forms: [own] }))).toBe(false);
  });

  it("with no card or no document there is nothing to measure", () => {
    expect(coversPage(null, JOB, documentOf({ controls: [node(rect(760, 500, 90, 40))] }))).toBe(false);
    expect(coversPage(CARD, JOB, undefined)).toBe(false);
  });

  it("on the job listings: nothing on the page counts, at any width, so a first visit always gets it", () => {
    const doc = documentOf({ forms: [node(rect(700, 600, 200, 100), { field: true })] });
    for (const path of ["/jobs", "/jobs/"]) expect(coversPage(CARD, path, doc), path).toBe(false);
    for (const path of ["/tracker", "/jobs/remote", JOB]) expect(coversPage(CARD, path, doc), path).toBe(true);
  });
});

describe("a field being typed in", () => {
  const field = (matches: boolean, extra: object = {}) => ({ matches: () => matches, ...extra }) as unknown as Element;
  it("is a field or an editable element outside the card, nothing else", () => {
    const own = field(true);
    const card = node(rect(0, 0, 10, 10), { inside: [own] }) as unknown as Element;
    expect(isTypingField(field(true), card)).toBe(true);
    expect(isTypingField(field(true), null)).toBe(true);
    expect(isTypingField(field(false, { isContentEditable: true }), card)).toBe(true);
    expect(isTypingField(field(false), card)).toBe(false);
    expect(isTypingField(own, card)).toBe(false);
    for (const nothing of [null, undefined, {}]) expect(isTypingField(nothing, card)).toBe(false);
  });
});

describe("the card, from page to page", () => {
  const NOW = new Date(2027, 2, 3, 12).getTime();
  let store: Map<string, string>;
  let width: number;
  let page: Page;
  let focused: unknown;
  let listeners: Map<string, ((e: object) => void)[]>;
  const FIELD = { matches: () => true };
  const BUTTON = { matches: () => false };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    store = new Map();
    width = 1360;
    page = { controls: [SAVE] };
    h.path = "/tracker";
    h.covers.mockReturnValue(false);
    vi.stubGlobal("window", {
      get innerWidth() {
        return width;
      },
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    });
    focused = null;
    listeners = new Map();
    vi.stubGlobal("document", {
      get activeElement() {
        return focused;
      },
      body: {},
      querySelectorAll: (selector: string) => documentOf(page).querySelectorAll(selector),
      addEventListener: (type: string, fn: (e: object) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]),
      removeEventListener: (type: string, fn: (e: object) => void) => void listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function start(path = "/tracker") {
    h.path = path;
    const inst = new Inst();
    const props = { userId: "user-a", layout: "seeker" as const };
    let out = await settle(inst, FeedbackCard, props);
    const view = () => findByProp(out, "onSubmit")?.props as Record<string, unknown> | undefined;
    return {
      isOpen: () => view()?.open === true,
      step: () => view()?.step,
      drawsButton: () => renderToStaticMarkup(out as ReactElement).includes('data-testid="feedback-launcher"'),
      async focus(to: unknown) {
        const from = focused;
        focused = to;
        for (const fn of listeners.get("focusout") ?? []) if (from) fn({ target: from, relatedTarget: to });
        for (const fn of listeners.get("focusin") ?? []) if (to) fn({ target: to, relatedTarget: from });
        out = await settle(inst, FeedbackCard, props);
      },
      async go(to: string) {
        h.path = to;
        out = await settle(inst, FeedbackCard, props);
      },
      async act(name: string) {
        (view()![name] as () => unknown)();
        out = await settle(inst, FeedbackCard, props);
      },
    };
  }
  const rested = () => Number(store.get(storageKey("user-a", "next-at")) ?? 0) > NOW;

  it("on a job's own page on a computer: the invitation", async () => {
    const card = await start(JOB);
    expect(card.isOpen()).toBe(true);
    expect(card.step()).toBe("invite");
  });

  it("on a job's own page on a phone: the button only, nothing rested; the next page opens it", async () => {
    width = 375;
    const card = await start(JOB);
    expect(card.isOpen()).toBe(false);
    expect(card.drawsButton()).toBe(true);
    expect(rested()).toBe(false);
    await card.go("/tracker");
    expect(card.isOpen()).toBe(true);
  });

  it("where it would cover Apply or Save: the button only, nothing rested", async () => {
    h.covers.mockReturnValue(true);
    const card = await start(JOB);
    expect(card.isOpen()).toBe(false);
    expect(card.drawsButton()).toBe(true);
    expect(rested()).toBe(false);
    expect(h.covers.mock.calls.at(-1)![2]).toBe(JOB);
  });

  it("an open invitation does not follow a phone user onto a job's page, and is back on the page after", async () => {
    width = 375;
    const card = await start("/tracker");
    expect(card.isOpen()).toBe(true);
    await card.go(JOB);
    expect(card.isOpen()).toBe(false);
    expect(card.drawsButton()).toBe(true);
    await card.go("/tracker");
    expect(card.isOpen()).toBe(true);
    expect(rested()).toBe(false);
  });

  it("an open invitation is measured again on each page", async () => {
    const card = await start("/tracker");
    h.covers.mockImplementation((_real, _card, path: string) => path === JOB);
    await card.go(JOB);
    expect(card.isOpen()).toBe(false);
  });

  it("a card the person is using stays with them", async () => {
    width = 375;
    const card = await start("/tracker");
    await card.act("onGive");
    await card.go(JOB);
    expect(card.isOpen()).toBe(true);
    expect(card.step()).toBe("question");
  });

  it("a dialog open at load: not then, and yes on the next page", async () => {
    page = { dialogs: [node(rect(10, 10, 100, 100))] };
    const card = await start("/tracker");
    expect(card.isOpen()).toBe(false);
    page = {};
    await card.go("/refer");
    expect(card.isOpen()).toBe(true);
  });

  describe.each([390, 760, 1360])("on the job listings, %ipx wide", (wide) => {
    beforeEach(() => {
      width = wide;
      page = { forms: [node(rect(700, 600, 200, 100), { field: true })] };
      // The real measurement, against a card that stands on that form.
      h.covers.mockImplementation((real: (...a: unknown[]) => boolean, _card: unknown, ...rest: unknown[]) => real(CARD, ...rest));
    });

    it("opens over the search box, steps aside while something is typed in, and comes back, resting nothing", async () => {
      const card = await start("/jobs");
      expect(card.isOpen()).toBe(true);
      await card.focus(FIELD);
      expect(card.isOpen()).toBe(false);
      await card.focus(BUTTON);
      expect(card.isOpen()).toBe(true);
      await card.focus(FIELD);
      await card.focus(null);
      expect(card.isOpen()).toBe(true);
      expect(rested()).toBe(false);
    });

    it("is not drawn over a field already being typed in", async () => {
      focused = FIELD;
      const card = await start("/jobs");
      expect(card.isOpen()).toBe(false);
      await card.focus(null);
      expect(card.isOpen()).toBe(true);
    });

    it("leaves a card the person took up where it is, and stops watching", async () => {
      const card = await start("/jobs");
      await card.act("onGive");
      await card.focus(FIELD);
      expect(card.isOpen()).toBe(true);
      expect([...listeners.values()].flat()).toHaveLength(0);
    });

    it("a dialog open at load still blocks it", async () => {
      page = { ...page, dialogs: [node(rect(10, 10, 100, 100))] };
      const card = await start("/jobs");
      expect(card.isOpen()).toBe(false);
    });

    it("leaves other pages as they were: typing does not hide it", async () => {
      h.covers.mockReturnValue(false);
      page = { ...page, controls: [SAVE] };
      for (const path of ["/tracker", "/refer", JOB]) {
        if (path === JOB && width < 760) continue;
        focused = null;
        const card = await start(path);
        await card.focus(FIELD);
        expect(card.isOpen(), path).toBe(true);
      }
    });
  });
});
