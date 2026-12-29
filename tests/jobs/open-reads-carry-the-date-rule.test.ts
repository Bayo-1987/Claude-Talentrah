/**
 * EXPIRED-AT-READ: a job past its closing date reads as closed at once, so `status = 'open'` alone no longer means "open". Every query in src/ and scripts/ that filters
 * `job_postings` on an open status must carry the date rule, `.or(OPEN_UNEXPIRED_FILTER)` (src/lib/jobs/posting-open.ts), IN THE SAME CHAIN, or be listed below with the
 * number of such chains in that file and the reason. A builder variable (`query.eq("status", "open")`, no `.from()` in sight) is treated as job_postings.
 *
 * NOT COVERED here: comparisons in code on rows already read (they use `isOpen`, which needs `expires_at` to compile), and SQL functions (tests/jobs/expired-at-read-database.test.ts).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "../..");

/** The chains (as one line each) that filter job_postings on an open status without the date rule. */
export function openReadsWithoutDateRule(source: string, fileName = "x.ts"): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map<number, string>();
  const literal = (n: ts.Node | undefined) => (n && ts.isStringLiteralLike(n) ? n.text : null);
  const hasOpen = (n: ts.Node): boolean => literal(n) === "open" || (ts.isArrayLiteralExpression(n) && n.elements.some(hasOpen));

  const visit = (node: ts.Node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    const [first, second, third] = node.arguments;
    const column = literal(first);
    const onStatus = column === "status" || column === "job_postings.status";
    const filtersOpen =
      (onStatus && (method === "eq" || method === "in") && !!second && hasOpen(second)) ||
      (onStatus && method === "filter" && !!third && ["open", "(open)"].includes(literal(third) ?? "")) ||
      (method === "match" && !!first && ts.isObjectLiteralExpression(first) && first.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(file) === "status" && hasOpen(p.initializer)));
    if (!filtersOpen) return;

    let chain: ts.Node = node;
    while (chain.parent && ((ts.isPropertyAccessExpression(chain.parent) && chain.parent.expression === chain) || (ts.isCallExpression(chain.parent) && chain.parent.expression === chain))) chain = chain.parent;
    const text = chain.getText(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s+/g, " ");
    const table = /\.from\(\s*["'`]([a-z_]+)["'`]/.exec(text)?.[1];
    if (column !== "job_postings.status" && table !== undefined && table !== "job_postings") return;
    const rule = column === "job_postings.status" ? /\.or\(\s*OPEN_UNEXPIRED_FILTER, \{ referencedTable: "job_postings" \}/ : /\.or\(\s*OPEN_UNEXPIRED_FILTER\s*\)/;
    if (!rule.test(text)) found.set(chain.getStart(file), text);
  };
  visit(file);
  return [...found.values()];
}

const ALLOWED: Record<string, { chains: number; reason: string }> = {
  "src/lib/jobs/expiry.ts": {
    chains: 10,
    reason: "The sweeps themselves: they look for open rows to CLOSE (the employer-date update, and a read, an update and a count for each of the three external rules). Past-dated rows are what they are after.",
  },
  "src/lib/jobs/lifecycle.ts": { chains: 1, reason: "A dry run counting the sheet rows the owner's close-SQL would close by age; it offers nothing to anyone, and an expired row is still one to close." },
  "src/lib/jobs/ingest.ts": {
    chains: 3,
    reason: "Ingest's own closing reads and write: the empty-fetch count, the source's open rows for the freshness sweep, and the close of a listed row now past its date. An expired open row must be seen here.",
  },
  "scripts/import-jobs-sheet.ts": { chains: 1, reason: "The import's undo closes every still-open row of that import, expired ones included." },
  "scripts/backfill-work-type.ts": { chains: 1, reason: "A one-off data backfill of work_type; it offers nothing to anyone, and an expired row may keep a correct work type." },
};

function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(path.join(ROOT, rel)).isDirectory() ? sources(rel) : /\.tsx?$/.test(name) ? [rel] : [];
  });
}

describe("every read of open job postings carries the closing-date rule", () => {
  const offenders = Object.fromEntries(
    [...sources("src"), ...sources("scripts")].map((rel) => [rel, openReadsWithoutDateRule(readFileSync(path.join(ROOT, rel), "utf8"), rel)] as const).filter(([, found]) => found.length > 0),
  );

  it("nothing outside the allow-list filters on open status alone", () => {
    const unlisted = Object.fromEntries(Object.entries(offenders).filter(([rel]) => !(rel in ALLOWED)));
    expect(unlisted, "add .or(OPEN_UNEXPIRED_FILTER) to the chain, or list the file above with the reason").toEqual({});
  });

  it("each allow-listed file has exactly the chains its reason accounts for, so a new one in the same file fails too", () => {
    expect(Object.fromEntries(Object.keys(ALLOWED).map((rel) => [rel, offenders[rel]?.length ?? 0]))).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([rel, a]) => [rel, a.chains])));
  });

  it("catches a bare read, a split builder, an embedded filter and a list of statuses, and accepts the rule", () => {
    const flagged = (code: string) => openReadsWithoutDateRule(code).length;
    expect(flagged(`supabase.from("job_postings").select("id").eq("status", "open");`)).toBe(1);
    expect(flagged(`query = query.eq("status", "open");`)).toBe(1);
    expect(flagged(`supabase.from("job_postings").select("id").in("status", ["open", "draft"]);`)).toBe(1);
    expect(flagged(`supabase.from("job_postings").select("id").match({ status: "open" });`)).toBe(1);
    expect(flagged(`supabase.from("match_scores").select("job_postings!inner(status)").eq("job_postings.status", "open");`)).toBe(1);
    // The rule on the parent table does not cover the embedded one.
    expect(flagged(`supabase.from("match_scores").select("x").eq("job_postings.status", "open").or(OPEN_UNEXPIRED_FILTER);`)).toBe(1);
    expect(flagged(`supabase.from("job_postings").select("id").eq("status", "open").or(OPEN_UNEXPIRED_FILTER);`)).toBe(0);
    expect(flagged(`supabase.from("match_scores").select("x").eq("job_postings.status", "open").or(OPEN_UNEXPIRED_FILTER, { referencedTable: "job_postings" });`)).toBe(0);
    expect(flagged(`supabase.from("interview_offers").select("id").eq("status", "open");`)).toBe(0);
    expect(flagged(`supabase.from("job_postings").select("id").eq("status", "closed");`)).toBe(0);
  });
});
