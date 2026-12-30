/**
 * JOB-PAGE-PREFETCH-AND-EXTRA-READS: a list of jobs fetches no job page before a click.
 *
 * A job page is rendered on the server for every fetch of it, so `next/link`'s default (fetch each link that scrolls into view)
 * turned one visit to a 30-job list into 30 job-page renders and their database reads. Two halves: each list component is
 * rendered and its job links are checked, and every `.tsx` under `src` is read so that a NEW job link cannot be added without
 * the same prop. Rows are invented.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: unknown; prefetch?: boolean | null; children?: React.ReactNode }) => (
    <a href={String(href)} data-prefetch={prefetch === false ? "off" : "on"}>
      {children}
    </a>
  ),
}));

import { BellView } from "@/components/notifications/notification-bell";
import { JobCard } from "@/components/jobs/job-card";
import { PublicJobRow } from "@/components/jobs/public-job-row";
import { JobsPublicLanding } from "@/components/jobs/public-landing";
import { isJobPagePath } from "@/lib/jobs/job-id";

const ID = "00000000-0000-4000-8000-00000000b001";

/** `[href, prefetch]` of every link rendered. */
const links = (html: string): Array<[string, string]> => [...html.matchAll(/<a href="([^"]*)" data-prefetch="(on|off)"/g)].map((m) => [m[1], m[2]]);
const jobLinks = (html: string) => links(html).filter(([href]) => isJobPagePath(href));

const job = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    title: "Welder",
    company_name: "Fixture Co",
    description: "A real posting.",
    description_preview: "A real posting.",
    location: "Lagos",
    work_type: null,
    employment_type: null,
    seniority: null,
    external_url: null,
    external_source: null,
    status: "open",
    source_type: "external",
    posted_at: new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
    expires_at: null,
    ...over,
  }) as never;

describe("isJobPagePath", () => {
  it.each([`/jobs/${ID}`, `/jobs/${ID}?from=bell`, `/jobs/${ID}#top`, `/jobs/${ID}/go`])("%s is a job's page", (p) => expect(isJobPagePath(p)).toBe(true));
  it.each(["/jobs", "/jobs/remote", "/jobs/in/lagos", "/jobs/not-an-id", "/tracker", `/employer/jobs/${ID}`])("%s is not", (p) => expect(isJobPagePath(p)).toBe(false));
});

describe("each list of jobs renders its job links with prefetch off", () => {
  it("the signed-in card: the title, and 'See how to apply'", () => {
    const html = renderToStaticMarkup(
      <JobCard
        job={job()}
        score={75}
        isSaved={false}
        applicationStage={null}
        explanation={{ matchedSkills: [], missingSkills: [], seniorityAlignment: "unknown" }}
        origin="https://talentrah.test"
        countryState="none"
        hasBaseResume
        applicantCount={null}
      />,
    );
    expect(html).toContain("See how to apply");
    expect(jobLinks(html)).toEqual([
      [`/jobs/${ID}`, "off"],
      [`/jobs/${ID}`, "off"],
    ]);
  });

  it("the public row of the city and remote pages", () => {
    expect(jobLinks(renderToStaticMarkup(<PublicJobRow job={job()} />))).toEqual([[`/jobs/${ID}`, "off"]]);
  });

  it("the signed-out /jobs page", () => {
    const rows = Array.from({ length: 6 }, (_, i) => job({ id: `00000000-0000-4000-8000-00000000b01${i}` }));
    const found = jobLinks(renderToStaticMarkup(<JobsPublicLanding total={6} jobs={rows} facets={[]} />));
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(found.filter(([, prefetch]) => prefetch !== "off")).toEqual([]);
  });

  it("the notification list: a job's link is off, other links are as they were", () => {
    const item = (id: string, link: string) => ({ id, title: "t", body: "b", link, read: false, createdAt: new Date().toISOString() }) as never;
    const html = renderToStaticMarkup(
      <BellView open items={[item("1", `/jobs/${ID}`), item("2", "/tracker"), item("3", "/jobs/in/lagos")]} unreadCount={3} onToggle={() => {}} onOpenItem={() => {}} onMarkAll={() => {}} />,
    );
    expect(links(html).filter(([href]) => href === `/jobs/${ID}` || href === "/tracker" || href === "/jobs/in/lagos")).toEqual([
      [`/jobs/${ID}`, "off"],
      ["/tracker", "on"],
      ["/jobs/in/lagos", "on"],
    ]);
  });
});

/*
 * The guard. A job link is a `<Link>` whose href builds `/jobs/<something>`: a template or a concatenation that starts with
 * exactly "/jobs/" and goes on with a value, written in the href or in a const of the same file. It cannot see a path built
 * in another file and passed in as data; the notification list is the one such case and is rendered above.
 */
function jobLinkProblems(source: string, file: string): { found: string[]; missing: string[] } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const linkNames = new Set<string>();
  const jobPaths = new Set<string>();
  // Where the href GOES, not anything it mentions: `/signup?redirectTo=…/jobs/x` is a link to sign up.
  const buildsJobPath = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return jobPaths.has(node.text);
    if (ts.isTemplateExpression(node)) return node.head.text === "/jobs/" || (node.head.text === "" && buildsJobPath(node.templateSpans[0].expression));
    if (ts.isParenthesizedExpression(node)) return buildsJobPath(node.expression);
    if (ts.isConditionalExpression(node)) return buildsJobPath(node.whenTrue) || buildsJobPath(node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return (ts.isStringLiteral(node.left) && node.left.text === "/jobs/") || buildsJobPath(node.left);
      return buildsJobPath(node.left) || buildsJobPath(node.right);
    }
    return false;
  };
  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text === "next/link" && node.importClause?.name) linkNames.add(node.importClause.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && buildsJobPath(node.initializer)) jobPaths.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(tree);
  const found: string[] = [];
  const missing: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && linkNames.has(node.tagName.getText(tree))) {
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const value = (name: string) => attrs.find((a) => a.name.getText(tree) === name)?.initializer;
      const href = value("href");
      if (href && ts.isJsxExpression(href) && href.expression && buildsJobPath(href.expression)) {
        const where = `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`;
        found.push(where);
        if (value("prefetch")?.getText(tree) !== "{false}") missing.push(where);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { found, missing };
}

const ROOT = path.resolve(__dirname, "../..");
const tsx = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tsx(path.join(dir, e.name)) : e.name.endsWith(".tsx") ? [path.join(dir, e.name)] : []));

describe("no job link anywhere in src is fetched ahead", () => {
  const scans = tsx(path.join(ROOT, "src")).map((f) => jobLinkProblems(readFileSync(f, "utf8"), path.relative(ROOT, f).split(path.sep).join("/")));

  it("every <Link> that builds a job path has prefetch={false}", () => {
    expect(scans.flatMap((s) => s.missing)).toEqual([]);
  });

  it("is not vacuous: it finds the four links of the three list components", () => {
    const files = scans.flatMap((s) => s.found).map((w) => w.split(":")[0]);
    for (const file of ["src/components/jobs/job-card.tsx", "src/components/jobs/public-job-row.tsx", "src/components/jobs/public-landing.tsx"]) expect(files).toContain(file);
    expect(files.length).toBeGreaterThanOrEqual(4);
  });

  it("can fail: a template, a concatenation, a const and a renamed import are each caught; other links are not", () => {
    const bad = `import L from "next/link"; const to = \`/jobs/\${id}\`;
      export const A = () => (<><L href={\`/jobs/\${job.id}\`}>a</L><L href={"/jobs/" + id}>b</L><L href={to} prefetch={true}>c</L><L href={open ? to : "/jobs"}>d</L></>);`;
    expect(jobLinkProblems(bad, "bad.tsx").missing).toHaveLength(4);
    const good = `import Link from "next/link";
      export const B = () => (<><Link href={\`/jobs/\${job.id}\`} prefetch={false}>a</Link><Link href="/jobs">b</Link><Link href={\`/jobs/in/\${city}\`}>c</Link><a href={\`/jobs/\${job.id}/go\`}>d</a><Link href={\`/signup?redirectTo=\${encodeURIComponent(\`/jobs/\${job.id}\`)}\`}>e</Link></>);`;
    expect(jobLinkProblems(good, "good.tsx").missing).toEqual([]);
  });
});
