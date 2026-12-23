/** FEEDBACK-WIDGET-1: the flag row, the privacy wording, the two mount points, and nothing changed in the existing feedback feature's write path. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const migration = () => read(`supabase/migrations/${readdirSync(join(ROOT, "supabase/migrations")).find((f) => f.endsWith("_feedback_card.sql"))}`);
/** The statements without their comments. */
const statements = () => migration().replace(/^\s*--.*$/gm, "");
const walk = (dir: string): string[] => readdirSync(join(ROOT, dir)).flatMap((f) => (statSync(join(ROOT, dir, f)).isDirectory() ? walk(`${dir}/${f}`) : [`${dir}/${f}`]));

describe("the migration", () => {
  it("inserts the feedback_card flag switched off", () => {
    expect(migration()).toMatch(/insert into public\.feature_flags \(key, label, enabled\) values\s*\('feedback_card', '[^']+', false\)/);
  });

  it("turns row level security on, takes every privilege from the client roles and grants none back", () => {
    const sql = statements();
    expect(sql).toContain("alter table public.feedback_card_responses enable row level security;");
    expect(sql).toContain("revoke all on public.feedback_card_responses from anon, authenticated;");
    expect(sql).not.toMatch(/grant[^;]*to[^;]*\b(anon|authenticated|public)\b/i);
    expect(sql).not.toMatch(/create policy/i);
  });

  it("has a rollback that drops the table and the flag", () => {
    const name = readdirSync(join(ROOT, "supabase/rollbacks")).find((f) => f.endsWith("_feedback_card.rollback.sql"));
    const sql = read(`supabase/rollbacks/${name}`);
    expect(sql).toContain("drop table if exists public.feedback_card_responses;");
    expect(sql).toContain("delete from public.feature_flags where key = 'feedback_card';");
  });
});

describe("the privacy policy", () => {
  it("carries the owner-approved wording, word for word", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/legal/privacy/page");
    const { createElement } = await import("react");
    const text = renderToStaticMarkup(createElement(Page)).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
    expect(text).toContain(
      "Product feedback. If you answer the short feedback card in the app, we store your rating, your optional comment, the page you were on, your account type (job seeker or employer), your plan, and whether you used a phone or a computer, together with your account. We use it only to improve Talentrah, and only Talentrah administrators can read it. Please don't include sensitive personal details in your comment. It is deleted when you delete your account.",
    );
  });
});

describe("where the card is mounted", () => {
  it("once in the seeker shell and once in the employer layout, with the flag passed as a prop", () => {
    const uses = walk("src")
      .filter((f) => f.endsWith(".tsx"))
      .flatMap((f) => (read(f).match(/<FeedbackCardLazy\b/g) ?? []).map(() => f))
      .sort();
    expect(uses).toEqual(["src/app/employer/layout.tsx", "src/components/app-shell/app-shell.tsx"]);
    for (const f of uses) {
      expect(read(f)).toContain("feedbackCardEnabled()");
      expect(read(f)).toMatch(/<FeedbackCardLazy[^>]*enabled=\{feedbackCardOn\}/);
    }
  });

  it("both read the feedback_card flag, failing closed", () => {
    const reader = read("src/lib/feedback-card/enabled.ts");
    expect(reader).toContain('isFeatureEnabled("feedback_card")');
    expect(reader).toMatch(/catch \{\s*return false;/);
  });

  it("the signed-out branches never mount it", () => {
    const shell = read("src/components/app-shell/app-shell.tsx");
    expect(shell.indexOf("<FeedbackCardLazy")).toBeGreaterThan(shell.indexOf("const { profile } = session;"));
    const layout = read("src/app/employer/layout.tsx");
    expect(layout.indexOf("<FeedbackCardLazy")).toBeGreaterThan(layout.indexOf("if (!session)"));
  });
});

describe("the first-apply question", () => {
  it("is asked for seekers only: not organisation members, and not in the employer layout", () => {
    expect(read("src/components/app-shell/app-shell.tsx")).toMatch(/<FeedbackCardLazy[^>]*askApply=\{!isMember\}/);
    expect(read("src/app/employer/layout.tsx")).not.toContain("askApply={");
  });
});
