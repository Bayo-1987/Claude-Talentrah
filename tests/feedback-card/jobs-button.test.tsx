/**
 * FEEDBACK-WIDGET-1 item 3: the floating "Feedback" button is not drawn on the job listings, where it sat over job cards' buttons; the card still opens by itself there.
 * FEEDBACK-CARD-3: a job's own page is not a listing and has the button. The controller and its view are real; React's hooks and the pathname are the only fakes.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByProp, Inst, settle } from "./support/hooks";

const h = vi.hoisted(() => ({ path: "/jobs" }));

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

import { FeedbackCard } from "@/components/feedback-card/feedback-card";
import { storageKey } from "@/lib/feedback-card/schedule";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", { innerWidth: 1360, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type Props = { userId: string; layout: "seeker" | "employer" };

async function load(path: string, layout: "seeker" | "employer" = "seeker") {
  h.path = path;
  const inst = new Inst();
  const props: Props = { userId: "user-a", layout };
  let out = await settle(inst, FeedbackCard, props);
  const view = () => findByProp(out, "onSubmit")?.props as Record<string, unknown> | undefined;
  return {
    isOpen: () => view()?.open === true,
    /** What a closed card draws: the small button, or nothing. */
    drawsButton: () => renderToStaticMarkup(out as ReactElement).includes('data-testid="feedback-launcher"'),
    async act(name: string) {
      (view()![name] as () => unknown)();
      out = await settle(inst, FeedbackCard, props);
    },
  };
}

/** The person has acted: nothing opens by itself, so what a closed card draws can be seen. */
const resting = () => store.set(storageKey("user-a", "next-at"), String(Date.now() + 86_400_000));

describe("no floating button on the job listings", () => {
  beforeEach(resting);

  it.each(["/jobs", "/jobs/", "/jobs?tab=external", "/jobs/remote", "/jobs/in/lagos", "/jobs/remote/nigeria"])("%s", async (path) => {
    expect((await load(path)).drawsButton()).toBe(false);
  });

  it.each([
    ["/jobs/3f2b8c1a-9d4e-4f6a-8b2c-1d3e5f7a9b0c", "seeker"],
    ["/tracker", "seeker"],
    ["/resume-builder", "seeker"],
    ["/jobseekers", "seeker"],
    ["/employer/jobs", "employer"],
  ] as const)("%s keeps it", async (path, layout) => {
    expect((await load(path, layout)).drawsButton()).toBe(true);
  });

  it("/dashboard only redirects and never renders; the card's route list still refuses it, unchanged", async () => {
    expect((await load("/dashboard")).drawsButton()).toBe(false);
  });
});

describe("the card itself is unchanged on the listings", () => {
  it.each(["/jobs", "/jobs/remote", "/jobs/in/lagos", "/jobs/remote/nigeria"])("still opens by itself on %s", async (path) => {
    expect((await load(path)).isOpen()).toBe(true);
  });

  it("closing it on /jobs leaves no button behind", async () => {
    const card = await load("/jobs");
    await card.act("onClose");
    expect(card.isOpen()).toBe(false);
    expect(card.drawsButton()).toBe(false);
  });
});
