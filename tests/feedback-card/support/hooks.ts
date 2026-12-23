/**
 * The repo has no DOM or component-test library, so (as tests/pwa/employer-install-strip-behaviour.test.tsx does) React's hooks become slots that live across renders, `render()` runs the
 * component again, and effects run after each render with their cleanups. The test file mocks "react" to route useState, useRef and useEffect to `hooks.current`.
 */
export const hooks = { current: null as null | Inst };

type El = { type: unknown; props: Record<string, unknown> };
const isEl = (n: unknown): n is El => typeof n === "object" && n !== null && "type" in n && "props" in n;

export class Inst {
  slots: unknown[] = [];
  cursor = 0;
  dirty = false;
  private effects: Array<[number, () => void | (() => void), unknown[] | undefined]> = [];
  private cleanups: Record<number, void | (() => void)> = {};
  private prevDeps: Record<number, unknown[] | undefined> = {};

  useState = (init: unknown) => {
    const i = this.cursor++;
    if (!(i in this.slots)) this.slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
    return [
      this.slots[i],
      (next: unknown) => {
        const value = typeof next === "function" ? (next as (p: unknown) => unknown)(this.slots[i]) : next;
        if (value !== this.slots[i]) this.dirty = true;
        this.slots[i] = value;
      },
    ];
  };
  useRef = (init: unknown) => {
    const i = this.cursor++;
    if (!(i in this.slots)) this.slots[i] = { current: init };
    return this.slots[i];
  };
  useEffect = (fn: () => void | (() => void), deps?: unknown[]) => {
    this.effects.push([this.cursor++, fn, deps]);
  };

  render<P>(Component: (props: P) => unknown, props: P): unknown {
    hooks.current = this;
    this.cursor = 0;
    this.dirty = false;
    this.effects = [];
    const out = Component(props);
    hooks.current = null;
    for (const [i, fn, deps] of this.effects) {
      const prev = this.prevDeps[i];
      const changed = !(i in this.prevDeps) || !deps || !prev || deps.length !== prev.length || deps.some((d, k) => d !== prev[k]);
      if (changed) {
        const cleanup = this.cleanups[i];
        if (typeof cleanup === "function") cleanup();
        this.cleanups[i] = fn();
        this.prevDeps[i] = deps;
      }
    }
    return out;
  }
}

const flush = () => new Promise<void>((r) => setImmediate(r));

/** Render, then keep re-rendering while the instance says its state changed (async work needs a few turns to land). */
export async function settle<P>(inst: Inst, Component: (p: P) => unknown, props: P): Promise<unknown> {
  let out = inst.render(Component, props);
  for (let i = 0; i < 20; i += 1) {
    await flush();
    await flush();
    if (!inst.dirty) break;
    out = inst.render(Component, props);
  }
  return out;
}

/** The first element in the tree that carries the named handler prop. */
export function findByProp(node: unknown, prop: string): El | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findByProp(n, prop);
      if (hit) return hit;
    }
    return null;
  }
  if (!isEl(node)) return null;
  if (typeof node.props[prop] === "function") return node;
  return findByProp(node.props.children, prop);
}
