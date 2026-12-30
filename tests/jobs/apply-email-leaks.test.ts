/**
 * The address a posting can be applied to by email is public on exactly two surfaces: the signed-in job page's Apply area and the signed-in feed card (PR-E1). On both it is behind the
 * "Apply by email" button (a mailto link) and "Copy address", never printed as text (PR-E3, the owner's decision).
 * It must not reach structured data, the page's meta tags, the share image, the sitemap, the embed widget, a digest or an e-mail.
 *
 *   - structured data: the JSON-LD built for a job that has the column set contains neither the address nor `mailto`;
 *   - source scan: the files that NAME the column are exactly the allowlist below. Any other file that starts to read it fails here until the list is changed on purpose.
 *     The share image and the page's metadata read the same row, so they are also checked by name.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApplyByEmailLink, ApplyByEmailNote } from "@/components/jobs/apply-by-email";
import { buildJobPostingJsonLd } from "@/lib/seo/job-posting-jsonld";

const ROOT = process.cwd();
const ADDRESS = "careers@example.test";

describe("structured data", () => {
  const job = (over: Record<string, unknown>) => ({
    id: "job-1", organization_id: "org-1", title: "Support Lead", company_name: "Acme", description: "<p>Do support work for customers across Nigeria.</p>", location: "Lagos, Nigeria", work_type: "onsite", employment_type: "full_time", status: "open",
    source_type: "internal", external_url: null, apply_email: ADDRESS, posted_at: new Date().toISOString(), expires_at: null, import_feed_id: null, organizations: { name: "Acme", website: null, logo_url: null }, ...over,
  });
  it.each([
    ["address only", job({})],
    ["address and company link", job({ external_url: "https://careers.acme.test/1" })],
    ["an imported posting with an address", job({ source_type: "internal", import_feed_id: "11111111-1111-4111-8111-111111111111" })],
    ["an internal posting with an address", job({ source_type: "internal" })],
  ])("the JSON-LD for %s names neither the address nor mailto", (_name, row) => {
    const ld = buildJobPostingJsonLd(row as never);
    expect(ld, "the fixture must produce structured data, or this test proves nothing").not.toBeNull();
    const text = JSON.stringify(ld);
    expect(text).not.toContain(ADDRESS);
    expect(text).not.toContain("example.test");
    expect(text.toLowerCase()).not.toContain("mailto");
    expect(text).not.toContain("apply_email");
  });
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|sql|mjs|js)$/.test(name)) out.push(full);
  }
  return out;
}

describe("where the column is named (source scan)", () => {
  const ALLOWED = [
    "src/app/(app)/jobs/(feed)/page.tsx", // FEED_COLUMNS
    "src/app/(app)/jobs/[id]/page.tsx", // the Apply area
    "src/components/jobs/job-card.tsx", // the card's prop type and Apply area
    "src/lib/account-export/manifest.ts", // names only the audit table job_posting_apply_email_events (excluded from the export)
    "src/app/employer/jobs/[id]/applicants/page.tsx", // PR-E2b: reads the column to say "Applications arrive by email" instead of listing applicants (the address is not rendered)
    "src/app/employer/jobs/[id]/edit/page.tsx", // PR-E2b: the employer's own edit screen reads the address (its own row) to prefill the form's input
    "src/app/employer/jobs/page.tsx", // PR-E2b: Jobs Posted selects the column to pass a flag to the row (the address does not reach the row)
    "src/app/api/employer/job-assessment-exercise/route.ts", // PR-E2b: reads the column to refuse an exercise upload for a job that takes applications by email
    "src/lib/applications/actions.ts", // PR-E2b: performInAppApply reads the column to refuse an in-app apply to such a job
    "src/lib/applications/application-form.ts", // server-side only, to know whether the job's application form applies; never returned
    "src/lib/auto-apply/actions.ts", // PR-E2b: confirm re-reads the job (through the queue row's embed) so a row that predates the switch is not confirmed
    "src/lib/auto-apply/listable-pending.ts", // PR-E2b: the review list's job embed selects the column so such a row is not offered
    "src/lib/auto-apply/queue-read.ts", // PR-E2b: isListableQueueRow's row type carries the column
    "src/lib/auto-apply/queue.ts", // PR-E2b: the scan's job read selects the column so such a job is not queued
    "src/lib/employer/apply-method.ts", // PR-E2b: the employer write path; the only caller of the 0275 function, and it names the function (set_job_apply_email)
    "src/lib/jobs/apply-email.ts", // the helper (named in its header)
    "src/lib/jobs/posting-apply-email.ts", // PR-E2b: the one place that asks "does this posting take applications by email?"; surfaces call it and do not name the column
    "src/lib/jobs/import-markers.ts", // jobs-feed defect: the search path's one extra read selects the column so a searched card can offer Apply by email like the unsearched feed does (the address is passed on to the card, which puts it only in a mailto href; tests/jobs/search-apply-controls.test.tsx checks it is never printed)
    "src/lib/jobs/job-columns.ts", // JOB_DETAIL_COLUMNS
    "src/lib/jobs/sheet-import/parse.ts", // the sheet reader names the sheet's own apply_email cell (moved from scripts/ so the admin uploader can use it; the address is never copied into the description)
    "src/lib/jobs/sheet-import/plan.ts", // the plan: an e-mail-only row's normalised address goes into the insert's apply_email field; never into the description, a preview line or a count (moved from scripts/)
    "src/lib/supabase/types.ts", // generated types
  ];
  const named = sourceFiles(path.join(ROOT, "src"))
    .filter((f) => readFileSync(f, "utf8").includes("apply_email"))
    .map((f) => path.relative(ROOT, f))
    .sort();

  it("only the allowlisted files under src/ name apply_email", () => {
    expect(named).toEqual([...ALLOWED].sort());
  });

  it("the export manifest names apply_email only inside the audit table's name", () => {
    const manifest = readFileSync(path.join(ROOT, "src/lib/account-export/manifest.ts"), "utf8");
    expect(manifest).toContain("job_posting_apply_email_events");
    expect(manifest.split("job_posting_apply_email_events").join("")).not.toContain("apply_email");
  });

  it("the page's metadata function and the share image never name the address", () => {
    const page = readFileSync(path.join(ROOT, "src/app/(app)/jobs/[id]/page.tsx"), "utf8");
    const meta = page.slice(page.indexOf("export async function generateMetadata"), page.indexOf("export default async function JobDetailPage"));
    expect(meta.length).toBeGreaterThan(500);
    expect(meta).not.toMatch(/apply_email|applyEmail|mailto/);
    for (const f of ["src/app/(app)/jobs/[id]/opengraph-image.tsx", "src/app/(app)/jobs/[id]/job-for-request.ts", "src/app/sitemap.ts", "src/lib/embed/widget-html.ts", "src/lib/seo/job-posting-jsonld.ts"]) {
      expect(readFileSync(path.join(ROOT, f), "utf8"), f).not.toMatch(/apply_email|applyEmail|mailto/);
    }
  });

  it("no e-mail or digest template names it or builds a mailto link to a posting's address", () => {
    const templates = sourceFiles(path.join(ROOT, "src")).filter((f) => /(template|digest|email)/i.test(path.relative(ROOT, f)) && !f.endsWith("apply-email.ts") && !f.endsWith("apply-by-email.tsx"));
    expect(templates.length).toBeGreaterThan(0);
    for (const f of templates) expect(readFileSync(f, "utf8"), f).not.toMatch(/apply_email|applyEmail/);
  });

  it("the column is in the feed and detail select lists and in no other select list", () => {
    const columns = readFileSync(path.join(ROOT, "src/lib/jobs/job-columns.ts"), "utf8");
    expect(columns).toMatch(/JOB_DETAIL_COLUMNS =\s*"[^"]*\bapply_email\b/);
    expect(columns).not.toMatch(/JOB_EDIT_COLUMNS =\s*"[^"]*\bapply_email\b/);
    const feed = readFileSync(path.join(ROOT, "src/app/(app)/jobs/(feed)/page.tsx"), "utf8");
    const feedList = /const FEED_COLUMNS =\s*"([^"]*)"/.exec(feed)?.[1] ?? "";
    expect(feedList).toMatch(/\bapply_email\b/);
    const board = /const BOARD_AGGREGATE_COLUMNS =\s*"([^"]*)"/.exec(feed)?.[1] ?? "";
    expect(board.length).toBeGreaterThan(0);
    expect(board).not.toMatch(/apply_email/);
  });
});

describe("the address is never printed as text (PR-E3)", () => {
  const text = (html: string) => html.replace(/<[^>]*>/g, " ");

  it("the note names the button and Copy address and holds no address, even when one is handed to it", () => {
    const html = renderToStaticMarkup(createElement(ApplyByEmailNote, { address: ADDRESS } as object));
    expect(html).not.toContain(ADDRESS);
    expect(html).not.toContain("example.test");
    expect(text(html)).toContain("Apply by email");
    expect(text(html)).toContain("Copy address");
  });

  it.each(["page", "card"] as const)("the %s button carries the address only inside the mailto link, never as visible text or a label", (variant) => {
    const html = renderToStaticMarkup(createElement(ApplyByEmailLink, { address: ADDRESS, title: "Support Lead", variant }));
    expect(html).toContain(`href="mailto:${ADDRESS}?subject=`);
    const withoutHref = html.replace(/href="[^"]*"/g, "");
    expect(withoutHref).not.toContain(ADDRESS);
    expect(withoutHref).not.toContain("example.test");
    expect(text(withoutHref)).toContain("Apply by email");
  });

  it("only the importer and its sheet reader name apply_email outside src/ (the importer writes the column; the reader names the sheet's own apply_email cell)", () => {
    const scripts = sourceFiles(path.join(ROOT, "scripts"))
      .filter((f) => readFileSync(f, "utf8").includes("apply_email"))
      .map((f) => path.relative(ROOT, f))
      .sort();
    expect(scripts).toEqual(["scripts/import-jobs-sheet.ts", "scripts/jobs-sheet-import/parse.ts"]);
  });
});
