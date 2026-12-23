/**
 * Every admin and promotional email carries the company's postal address, one constant (src/lib/email/company.ts), above the unsubscribe link: announcements and promotions both, html and text, and the
 * operator's own test copy (it goes through the same builder). The privacy page reads the same constant and its rendered text must not change by a character. No hand-written module factory.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { absoluteUrl } from "@/lib/seo/site";
import * as flags from "@/lib/flags/read";
import * as provider from "@/lib/email/mass-send-provider";
import { COMPANY_ADDRESS_LINE } from "@/lib/email/company";
import { buildMassEmail, type MassEmail } from "@/lib/email/mass-send";
import { sendTestEmail } from "@/app/admin/(protected)/messages/test-send";
import PrivacyPolicyPage from "@/app/legal/privacy/page";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MASS_EMAIL_FROM;
});

const ADDRESS = "Talentrah is built by Zimcrest Technologies, JF4, Sky Memorial Complex, Zone 5, Wuse, Abuja, Nigeria";
const base = { identity: { from: "Talentrah <announce@mail.example.test>", replyTo: null }, to: "zq7.one@example.test", subject: "S", body: "Hello.\n\nSecond paragraph.", linkPath: null, firstName: "Ada" };
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

describe("the constant", () => {
  it("is exactly the confirmed address (the value, not just the code that reads it)", () => {
    expect(COMPANY_ADDRESS_LINE).toBe(ADDRESS);
  });
});

describe("the registered name", () => {
  it('the footer says "Zimcrest Technologies" and never "Talentrah Technologies" (the constant, both streams, html and text)', () => {
    const copies = [COMPANY_ADDRESS_LINE];
    for (const stream of ["announcements", "promotions"] as const) {
      const e = buildMassEmail({ ...base, stream, unsubscribeToken: "tok-n", consentLine: stream === "promotions" ? "You opted in to promotions." : null });
      copies.push(e.text, plain(e.html));
    }
    for (const copy of copies) {
      expect(copy).toContain("Zimcrest Technologies");
      expect(copy).not.toContain("Talentrah Technologies");
    }
  });
});

describe("admin and promotional email", () => {
  it.each(["announcements", "promotions"] as const)("%s: the address is in the html and the text exactly once, above the unsubscribe link, after the consent line", (stream) => {
    const consentLine = stream === "promotions" ? "You opted in to promotions." : null;
    const e = buildMassEmail({ ...base, stream, unsubscribeToken: "tok-f", consentLine });
    expect(count(e.text, ADDRESS)).toBe(1);
    expect(count(plain(e.html), ADDRESS)).toBe(1);
    const link = absoluteUrl(`/unsubscribe?token=tok-f&pref=${stream}`);
    expect(e.text.indexOf(ADDRESS)).toBeLessThan(e.text.indexOf(link));
    expect(e.html.indexOf(ADDRESS)).toBeLessThan(e.html.indexOf("Unsubscribe from"));
    if (consentLine) {
      expect(e.text.indexOf(consentLine)).toBeLessThan(e.text.indexOf(ADDRESS));
      expect(e.html.indexOf(consentLine)).toBeLessThan(e.html.indexOf(ADDRESS));
    }
  });

  it("the body above the footer is untouched: greeting and paragraphs are where they were", () => {
    const e = buildMassEmail({ ...base, stream: "announcements", unsubscribeToken: "tok-f", consentLine: null });
    expect(e.text.startsWith("Hi Ada,\n\nHello.\n\nSecond paragraph.")).toBe(true);
    expect(e.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("the operator's own test copy carries the address too (same builder)", async () => {
    process.env.MASS_EMAIL_FROM = "Talentrah <announce@mail.example.test>";
    vi.spyOn(flags, "isFeatureEnabled").mockResolvedValue(true);
    const sent: MassEmail[] = [];
    vi.spyOn(provider, "createResendMassProvider").mockReturnValue({
      readQuota: async () => null,
      sendBatch: async (emails: MassEmail[]) => {
        sent.push(...emails);
        return { kind: "ok", quota: null };
      },
    } as never);
    const answer = await sendTestEmail({ id: "m1", kind: "service_announcement", title: "Notice", body: "Body text.", link_path: null, channels: ["email"], consent_line: null }, "operator@example.test");
    expect(answer).toMatch(/Test sent/);
    expect(sent).toHaveLength(1);
    expect(count(sent[0].text, ADDRESS)).toBe(1);
  });
});

describe("one place", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  }
  it("no source file spells the address except the constant (the privacy page reads it)", () => {
    const offenders = walk(join(process.cwd(), "src")).filter((f) => /Sky Memorial/.test(readFileSync(f, "utf8"))).map((f) => f.slice(process.cwd().length + 1));
    expect(offenders).toEqual(["src/lib/email/company.ts"]);
  });

  it("the privacy page changes in ONE sentence (the registered name), and every other character of its text is as it was", () => {
    // FEEDBACK-WIDGET-1 added one owner-approved paragraph ("Product feedback."; its wording is pinned in tests/feedback-card/wiring.test.ts). It is cut out whole, so the hash below is still the original one.
    const rendered = renderToStaticMarkup(createElement(PrivacyPolicyPage as never));
    const html = rendered.replace(/<p><strong>Product feedback\.<\/strong>[\s\S]*?<\/p>/, "");
    expect(html).not.toBe(rendered);
    const text = plain(html);
    expect(text).toContain("Talentrah is built and operated by Zimcrest Technologies, JF4, Sky Memorial Complex, Zone 5, Wuse, Abuja, Nigeria. Information we collect");
    // The "Last updated" date moved with that paragraph. The old date is put back for the hash, and for nothing else.
    expect(count(text, "Last updated December 23, 2026")).toBe(1);
    const rest = text
      .replace("Last updated December 23, 2026", "Last updated October 3, 2026")
      .replace("Talentrah is built and operated by Zimcrest Technologies, JF4, Sky Memorial Complex, Zone 5, Wuse, Abuja, Nigeria.", "");
    expect(rest).not.toBe(text);
    // Pinned from the page as it was before the name change, with that one sentence cut out.
    expect(createHash("sha256").update(rest).digest("hex")).toBe("b1405bc1e60962fe88636b1804b736ebea9dca5ce9b48fbeae1e01c812c860fa");
  });
});
