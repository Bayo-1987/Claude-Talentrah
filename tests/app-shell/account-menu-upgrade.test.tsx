/**
 * UPGRADE-MENU-1: one "Upgrade" item in the signed-in account menu, linking to /billing, directly above Sign out, for every signed-in person (seeker and employer alike).
 *
 * The open menu is rendered through the real AccountMenu (not just its item list), with the one piece of state that opens it forced on, so what is checked is the markup a person gets
 * after clicking the avatar, including the default the two headers rely on: neither header passes an upgrade prop, so a header cannot forget the item or show it twice.
 * The props below are the ones each header really passes (src/components/app-shell/masthead.tsx and src/components/employer/employer-masthead.tsx); the wiring test at the end pins that.
 */
import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";

// The menu opens on click; the markup of an open menu is what matters here, so its one `useState(false)` (the open flag) starts true. Every other state is left real.
vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  return { ...real, useState: (init: unknown) => (init === false ? [true, () => undefined] : real.useState(init as never)) };
});
vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), usePathname: () => "/jobs", useRouter: () => ({ prefetch: () => undefined }) }));

import { AccountMenu, AccountMenuItems } from "@/components/app-shell/account-menu";
import { MarketingMasthead } from "@/components/marketing/marketing-masthead";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s+/g, " ");
const walk = (dir: string): string[] =>
  readdirSync(path.join(ROOT, dir)).flatMap((n) => {
    const rel = `${dir}/${n}`;
    return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
  });

const WHO = { initials: "AB", email: "account-email-text", displayName: "Ada Bello" };
// What each header passes today.
const SEEKER = { ...WHO, referHref: "/refer" } as const;
const SEEKER_AND_EMPLOYER = { ...WHO, referHref: "/refer", switchSide: { to: "employer", label: "Switch to Employer" } } as const;
const EMPLOYER = { ...WHO, size: "large", avatarTitle: "Stonebridge Talent" } as const;
const EMPLOYER_AND_SEEKER = { ...WHO, size: "large", switchSide: { to: "seeker", label: "Switch to Job seeker" } } as const;

type Item = { label: string; tag: string; href: string | null; className: string };
/** Every role="menuitem" in the open menu, in document order: its text, its element, its href (null for a button) and its classes. */
function items(html: string): Item[] {
  return [...html.matchAll(/<(a|button)\b([^>]*role="menuitem"[^>]*)>([^<]*)</g)].map((m) => ({
    label: m[3],
    tag: m[1],
    href: /href="([^"]*)"/.exec(m[2])?.[1] ?? null,
    className: /class="([^"]*)"/.exec(m[2])?.[1] ?? "",
  }));
}
const labels = (html: string) => items(html).map((i) => i.label);
const menuOf = (props: object) => renderToStaticMarkup(<AccountMenu {...(props as ComponentProps<typeof AccountMenu>)} />);
const upgrades = (html: string) => items(html).filter((i) => i.label === "Upgrade");

describe("Upgrade is in the open menu of every signed-in person", () => {
  it("a seeker's menu has Upgrade, a plain link to /billing", () => {
    const [u, ...rest] = upgrades(menuOf(SEEKER));
    expect(rest).toHaveLength(0);
    expect(u).toMatchObject({ tag: "a", href: "/billing" });
  });

  it("an employer's menu has it too", () => {
    const [u, ...rest] = upgrades(menuOf(EMPLOYER));
    expect(rest).toHaveLength(0);
    expect(u).toMatchObject({ tag: "a", href: "/billing" });
  });

  it("a person who can use both sides sees it ONCE, whichever header they are in", () => {
    for (const props of [SEEKER_AND_EMPLOYER, EMPLOYER_AND_SEEKER]) {
      const html = menuOf(props);
      expect(upgrades(html)).toHaveLength(1);
      expect(html.match(/href="\/billing"/g)).toHaveLength(1);
    }
  });

  it("it sits directly above Sign out, after every other item", () => {
    expect(labels(menuOf(SEEKER))).toEqual(["Settings", "Refer a Friend", "Upgrade", "Sign out"]);
    expect(labels(menuOf(SEEKER_AND_EMPLOYER))).toEqual(["Settings", "Refer a Friend", "Switch to Employer", "Upgrade", "Sign out"]);
    expect(labels(menuOf(EMPLOYER))).toEqual(["Settings", "Upgrade", "Sign out"]);
    expect(labels(menuOf(EMPLOYER_AND_SEEKER))).toEqual(["Settings", "Switch to Job seeker", "Upgrade", "Sign out"]);
  });

  it("a signed-out visitor has no account menu, so no Upgrade item", () => {
    const html = renderToStaticMarkup(<MarketingMasthead />);
    expect(html).not.toContain('aria-label="Account menu"');
    expect(html).not.toContain("Upgrade");
    expect(html).not.toContain("/billing");
  });

  it("the item list on its own (no upgrade prop) shows none: the item comes from the menu, not from the list", () => {
    const html = renderToStaticMarkup(<AccountMenuItems email="account-email-text" displayName="" settingsHref="/settings" itemClass="min-h-10" onNavigate={() => undefined} />);
    expect(labels(html)).toEqual(["Settings", "Sign out"]);
  });
});

describe("everything else in the menu is exactly as it was", () => {
  // Label, element and href of every existing item, in order. The one new entry is filtered out, so this fails if any other item is renamed, reordered, retargeted or changes element.
  const others = (props: object) => items(menuOf(props)).filter((i) => i.label !== "Upgrade").map(({ label, tag, href }) => ({ label, tag, href }));

  it("seeker", () => {
    expect(others(SEEKER)).toEqual([
      { label: "Settings", tag: "a", href: "/settings" },
      { label: "Refer a Friend", tag: "a", href: "/refer" },
      { label: "Sign out", tag: "button", href: null },
    ]);
  });
  it("seeker who can also use the employer side", () => {
    expect(others(SEEKER_AND_EMPLOYER)).toEqual([
      { label: "Settings", tag: "a", href: "/settings" },
      { label: "Refer a Friend", tag: "a", href: "/refer" },
      { label: "Switch to Employer", tag: "button", href: null },
      { label: "Sign out", tag: "button", href: null },
    ]);
  });
  it("employer", () => {
    expect(others(EMPLOYER)).toEqual([
      { label: "Settings", tag: "a", href: "/settings" },
      { label: "Sign out", tag: "button", href: null },
    ]);
  });
  it("employer who can also use the seeker side", () => {
    expect(others(EMPLOYER_AND_SEEKER)).toEqual([
      { label: "Settings", tag: "a", href: "/settings" },
      { label: "Switch to Job seeker", tag: "button", href: null },
      { label: "Sign out", tag: "button", href: null },
    ]);
  });
  it("the new item changes nothing about the forms: still one side-switch form (people with both sides) and one sign-out form, and Upgrade is in neither", () => {
    const html = menuOf(SEEKER_AND_EMPLOYER);
    const forms = html.match(/<form[\s\S]*?<\/form>/g) ?? [];
    expect(forms).toHaveLength(2);
    expect(forms.some((f) => f.includes("Upgrade"))).toBe(false);
    expect(menuOf(SEEKER).match(/<form/g)).toHaveLength(1);
  });
});

describe("the item is a real, big-enough target", () => {
  it("a real anchor with an href, not a button or a form, with the same row class as Settings (min height 40px, 44px on the employer header)", () => {
    for (const [props, minH] of [[SEEKER, "min-h-10"], [EMPLOYER, "min-h-11"]] as const) {
      const all = items(menuOf(props));
      const upgrade = all.find((i) => i.label === "Upgrade")!;
      const settings = all.find((i) => i.label === "Settings")!;
      expect(upgrade.tag).toBe("a");
      expect(upgrade.href).toBe("/billing");
      expect(upgrade.className.split(" ")).toContain(minH);
      expect(upgrade.className.split(" ")).toContain("flex");
      expect(upgrade.className).toBe(settings.className);
    }
  });
});

describe("one menu, so one place to get it right", () => {
  it("there is no second (mobile) account menu: AccountMenu is the only file in src that renders a Sign out menu item", () => {
    // Comments stripped: the headers' comments talk about Sign out; only code that renders a menu item with the sign-out action counts.
    const files = walk("src").filter((f) => /\.tsx$/.test(f) && /role="menuitem"/.test(code(f)) && /signOutAction/.test(code(f)));
    expect(files).toEqual(["src/components/app-shell/account-menu.tsx"]);
  });

  it("neither header passes its own upgrade prop: both get the item from the shared default, so neither can leave it out or add a second", () => {
    for (const file of ["src/components/app-shell/masthead.tsx", "src/components/employer/employer-masthead.tsx"]) {
      const c = code(file);
      const call = /<AccountMenu\b[^>]*?\/>/.exec(c)?.[0] ?? "";
      expect(call, `${file} renders <AccountMenu />`).not.toBe("");
      expect(call).not.toMatch(/upgrade/i);
    }
  });

  it("the label is spelled once in the menu component, exactly \"Upgrade\"", () => {
    const c = code("src/components/app-shell/account-menu.tsx");
    expect(c.match(/> Upgrade </g)).toHaveLength(1);
  });
});

describe("locales", () => {
  // The app has no translation files today: every string in the menu (Settings, Refer a Friend, Sign out, Switch to ...) is written in the component. So "the label exists in every locale file" is
  // satisfied by there being none to add it to. This fails the day one is added without the label, rather than letting that menu item go missing in one language.
  const LOCALE_DIR = /(^|\/)(locales?|i18n|translations?|dictionar(y|ies))\/|^(src\/)?messages\//i; // not src/app/admin/.../messages: that is the admin messaging inbox
  const LOCALE_FILE = /(^|\/)(en|fr|ha|ig|yo|pcm|sw|am|ar|pt|es|de)(-[A-Za-z]{2,4})?\.(json|ts)$/;
  const found = [...walk("src"), ...walk("public")].filter((f) => LOCALE_DIR.test(f) || (LOCALE_FILE.test(f) && !f.startsWith("src/lib/auth/")));
  it("every locale or dictionary file that exists carries the Upgrade label", () => {
    for (const f of found) expect(read(f), f).toContain("Upgrade");
  });
});
