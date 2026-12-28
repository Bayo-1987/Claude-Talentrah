import "server-only";
import { computeDedupFingerprint } from "../dedup";
import { extractStructuredJd, inferJobSeniority, stripHtml } from "../extract-jd";
import { normalizeLocation } from "../location";
import { schemaOrgSourceKey } from "../types";
import type { EmploymentType, NormalizedJobPosting, SalaryUnit, WorkType } from "../types";

const FETCH_TIMEOUT_MS = 15_000;
/**
 * Phase 1 is a curated pilot, not a crawler (same philosophy as
 * sources.config.ts's single-Greenhouse-board seed) — cap how many job
 * detail pages one listing fetch will follow, so a source with hundreds of
 * live postings can't turn a scheduled ingest into an unbounded crawl.
 */
const MAX_JOBS_PER_LISTING = 40;
const DETAIL_FETCH_CONCURRENCY = 5;

interface SkipReason {
  url: string;
  reason: string;
}

/** What this module actually asserts about a parsed JSON-LD object before
 * trusting it — see module doc below for why.
 *
 * Exported (like the mapping functions below) so
 * src/lib/employer/job-import can reuse this vetted parsing/mapping logic for
 * an employer's own "import from URL" fetch, rather than re-deriving a
 * second, unvetted JSON-LD reader. Ingestion and the employer import feature
 * read the exact same schema.org shape; only what happens after parsing
 * differs (upsert into the aggregation pipeline vs. pre-filling a form for
 * the employer to review). */
export interface ValidJobPostingBlock {
  title: string;
  description?: string;
  datePosted?: string;
  employmentType?: string;
  hiringOrganization: { name: string; logo?: string };
  jobLocation?: { address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string } };
  jobLocationType?: string;
  applicantLocationRequirements?: unknown;
  url?: string;
  /** Carried through unvalidated, same as employmentType — mapValidThrough
   * does the actual date parsing and is where an unparsable value gets
   * dropped rather than guessed at. */
  validThrough?: string;
  /** Untyped on purpose: schema.org's baseSalary is a MonetaryAmount whose
   * `value` is either a bare number or a nested QuantitativeValue, and a
   * malformed shape here must not throw — mapBaseSalary is where that gets
   * sorted out defensively. */
  baseSalary?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The contract-drift guard `greenhouse.ts`/`lever.ts` still lack: both cast
 * their API responses straight through with no shape check, so a change at the
 * source throws a raw TypeError and takes the whole batch with it. (A review
 * brief named that gap; the brief is not in this repo, so the durable
 * reference is those two files themselves.) This fetcher is greenfield, so the
 * guard is built in from the start rather than repeating the gap. A source publishing malformed markup for one listing must not zero
 * out every other listing in the same batch, so this returns a pass/fail
 * plus a human-readable reason rather than throwing.
 */
export function validateJobPosting(candidate: unknown): ValidJobPostingBlock | { error: string } {
  if (!isRecord(candidate)) return { error: "not an object" };
  if (candidate["@type"] !== "JobPosting") return { error: `@type is "${String(candidate["@type"])}", not "JobPosting"` };

  const title = candidate.title;
  if (typeof title !== "string" || !title.trim()) return { error: "missing or non-string title" };

  const org = candidate.hiringOrganization;
  const orgName = isRecord(org) ? org.name : undefined;
  if (typeof orgName !== "string" || !orgName.trim()) {
    return { error: "missing or malformed hiringOrganization.name" };
  }

  const jobLocation = candidate.jobLocation;
  const hasLocationObject = isRecord(jobLocation);
  const hasRemoteSignal =
    candidate.jobLocationType === "TELECOMMUTE" || candidate.applicantLocationRequirements !== undefined;
  if (!hasLocationObject && !hasRemoteSignal) {
    return { error: "no jobLocation and no remote flag (jobLocationType/applicantLocationRequirements)" };
  }

  const logo = isRecord(org) && typeof org.logo === "string" ? org.logo : undefined;

  return {
    title,
    description: typeof candidate.description === "string" ? candidate.description : undefined,
    datePosted: typeof candidate.datePosted === "string" ? candidate.datePosted : undefined,
    employmentType: typeof candidate.employmentType === "string" ? candidate.employmentType : undefined,
    hiringOrganization: { name: orgName, logo },
    jobLocation: hasLocationObject ? (jobLocation as ValidJobPostingBlock["jobLocation"]) : undefined,
    jobLocationType: typeof candidate.jobLocationType === "string" ? candidate.jobLocationType : undefined,
    applicantLocationRequirements: candidate.applicantLocationRequirements,
    url: typeof candidate.url === "string" ? candidate.url : undefined,
    validThrough: typeof candidate.validThrough === "string" ? candidate.validThrough : undefined,
    baseSalary: candidate.baseSalary,
  };
}

/**
 * `<script type="application/ld+json">` blocks can hold a single object, an
 * array of objects, or an object with a `@graph` array (schema.org allows
 * all three) — flatten to a plain array of candidate nodes regardless of
 * shape, same as Fuzu's and Workable's real pages both use (`@graph` for
 * page chrome like `Organization`/`WebSite`, a bare object for the
 * `JobPosting`/`ItemList` itself).
 */
export function extractJsonLdNodes(html: string): unknown[] {
  const nodes: unknown[] = [];
  const scriptRe = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html)) !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue; // malformed block on the page — skip it, not the whole page
    }
    if (Array.isArray(parsed)) {
      nodes.push(...parsed);
    } else if (isRecord(parsed) && Array.isArray(parsed["@graph"])) {
      nodes.push(...(parsed["@graph"] as unknown[]));
    } else {
      nodes.push(parsed);
    }
  }
  return nodes;
}

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.text();
}

/**
 * Does this block name a real, physical place?
 *
 * ONE definition, shared by `mapWorkType` and `formatLocation`, because the
 * two used to hold independent copies of it and that drift is the actual bug
 * this function exists to prevent: `formatLocation` already asked "is there a
 * usable address" (an `address` object AND at least one of
 * locality/region/country actually populated) while `mapWorkType` never asked
 * at all, so a posting could be rendered with a physical location and
 * simultaneously labelled fully remote. Change the definition here and both
 * callers move together; that is the whole point.
 */
function usableAddressParts(block: ValidJobPostingBlock): string[] {
  const addr = block.jobLocation?.address;
  if (!addr) return [];
  return [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(
    (part): part is string => Boolean(part),
  );
}

function hasUsableAddress(block: ValidJobPostingBlock): boolean {
  return usableAddressParts(block).length > 0;
}

/**
 * schema.org has NO "hybrid" value — the vocabulary offers `jobLocationType:
 * "TELECOMMUTE"` and nothing else — so hybrid has to be inferred, and the
 * only honest signal for it is the one the source actually emits: Workable
 * (the sole schema.org source this pipeline ingests) marks a hybrid role
 * TELECOMMUTE *and* keeps a real physical `jobLocation.address`, where a
 * fully-remote role carries the flag with no usable address.
 *
 * Verified against production before this changed: of 72 open schema-org
 * postings stored as `remote`, exactly the 28 that kept a physical address
 * were the 28 whose Workable `external_url` slug begins `hybrid-` — zero
 * exceptions in either direction.
 *
 * DELIBERATELY NOT keyed on `applicantLocationRequirements`, the other
 * remote-ish flag this schema exposes (see validateJobPosting above, which
 * accepts either as proof a location-less posting is real). A posting
 * carrying that flag AND a physical address is still hybrid: the address is
 * the only signal that separates hybrid from remote, and a second rule here
 * would just be a second thing to keep in sync.
 *
 * The `onsite` branch below was added later (see the work_type NULL-share
 * investigation this shipped under): with no TELECOMMUTE signal at all, a
 * posting that still states a real physical address has positive evidence
 * of being on-site there, and gets that label instead of falling through to
 * undefined. This is NOT the same move as "TELECOMMUTE with no address means
 * remote" above being flipped to a default — it is the opposite discipline
 * applied consistently: `undefined` is reserved for postings that give this
 * function nothing to go on (no address, no TELECOMMUTE), same as it always
 * was. `hasUsableAddress` is exactly the check `formatLocation` already
 * makes to decide whether it has anything to print, so a posting cannot end
 * up on-screen with a location string and still read `undefined` here.
 */
export function mapWorkType(block: ValidJobPostingBlock): WorkType | undefined {
  if (block.jobLocationType === "TELECOMMUTE") {
    return hasUsableAddress(block) ? "hybrid" : "remote";
  }
  return hasUsableAddress(block) ? "onsite" : undefined;
}

export function mapEmploymentType(raw: string | undefined): EmploymentType | undefined {
  if (!raw) return undefined;
  const text = raw.toUpperCase();
  if (text.includes("INTERN")) return "internship";
  if (text.includes("PART")) return "part_time";
  if (text.includes("CONTRACT") || text === "TEMPORARY") return "contract";
  if (text.includes("FULL")) return "full_time";
  return undefined;
}

/**
 * `validThrough` as ISO, or undefined. `Date.parse` accepts a wide range of
 * real-world formats (schema.org itself only requires ISO 8601, but sources
 * are inconsistent), and anything it cannot parse is dropped rather than
 * defaulted — the same "omit, never guess" rule Google's own JobPosting
 * guidance asks for, already applied to `expires_at` on the DB→markup side
 * in src/lib/seo/job-posting-jsonld.ts.
 */
function mapValidThrough(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return undefined;
  // A time was stated (midnight included): keep it. What a source means by an explicit 00:00 cannot be told apart from a real midnight, so it is not guessed at.
  if (/\d:\d{2}|T\d{2}/.test(raw)) return new Date(parsed).toISOString();
  // A DATE WITH NO TIME stays open until that day ends (UTC). Date.parse would read it as 00:00, closing the posting as its last day begins. An ISO date names its own day; any other written form
  // was read as local time, so its local calendar parts are the day that was written.
  const iso = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  const at = new Date(parsed);
  const [year, month, day] = iso ? [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])] : [at.getFullYear(), at.getMonth(), at.getDate()];
  return new Date(Date.UTC(year, month, day, 23, 59, 59, 999)).toISOString();
}

/** ISO 4217-shaped, uppercased. Not a real currency-code lookup — this app
 * has no reason to enumerate every ISO code, only to reject something that
 * obviously is not one before it reaches a column with no CHECK constraint
 * to catch it (see migration 0085 for why there is deliberately no
 * constraint). */
function mapCurrency(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const upper = raw.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? upper : undefined;
}

/** schema.org's unitText values (HOUR/DAY/WEEK/MONTH/YEAR, sometimes
 * "Annual" or a schema.org URL) mapped the same defensive, includes-based way
 * mapEmploymentType is — unmapped is omitted, never guessed. */
function mapSalaryUnit(raw: unknown): SalaryUnit | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.toUpperCase();
  if (text.includes("YEAR") || text.includes("ANNUM") || text.includes("ANNUAL")) return "year";
  if (text.includes("MONTH")) return "month";
  if (text.includes("WEEK")) return "week";
  if (text.includes("DAY")) return "day";
  if (text.includes("HOUR")) return "hour";
  return undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export interface ParsedSalary {
  min?: number;
  max?: number;
  currency?: string;
  unit?: SalaryUnit;
}

/**
 * schema.org's baseSalary is a MonetaryAmount wrapping a `value` that is
 * either a bare number (a single stated figure) or a nested QuantitativeValue
 * (minValue/maxValue/value, plus unitText) — both shapes appear in the wild,
 * and neither is guaranteed well-formed. Defensive per this file's contract-
 * drift guard: a malformed baseSalary must cost this ONE optional field, not
 * the listing it is attached to.
 *
 * Currency is required for a result at all — see types.ts's note on
 * NormalizedJobPosting.salaryCurrency. A number with no stated currency is
 * not a fact this app can act on or display, and guessing one (e.g.
 * defaulting to NGN) would be exactly the fabrication the task this shipped
 * under was explicit about never doing. An inverted range (max < min) is
 * treated the same way: not a range anyone stated, so omitted rather than
 * silently swapped or half-kept.
 */
export function mapBaseSalary(raw: unknown): ParsedSalary | undefined {
  if (!isRecord(raw)) return undefined;

  const currency = mapCurrency(raw.currency);
  if (!currency) return undefined;

  const valueNode = "value" in raw ? raw.value : raw;
  let min: number | undefined;
  let max: number | undefined;
  let unit: SalaryUnit | undefined;

  if (isFiniteNumber(valueNode)) {
    min = valueNode;
    max = valueNode;
  } else if (isRecord(valueNode)) {
    const minValue = isFiniteNumber(valueNode.minValue) ? valueNode.minValue : undefined;
    const maxValue = isFiniteNumber(valueNode.maxValue) ? valueNode.maxValue : undefined;
    const singleValue = isFiniteNumber(valueNode.value) ? valueNode.value : undefined;
    min = minValue ?? singleValue;
    max = maxValue ?? singleValue;
    unit = mapSalaryUnit(valueNode.unitText);
  }

  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && max < min) return undefined;

  return { min, max, currency, unit };
}

/**
 * The countries a posting STATES applicants may work from: `@type: Country` nodes in `applicantLocationRequirements`
 * (one node or an array), in the source's order, de-duplicated. Anything else is ignored — an AdministrativeArea (a
 * state or region) is not a country and must not be reported as one, and a bare string has no `@type` to say what it
 * is. Empty when the source stated nothing: this never supplies a country the source did not.
 */
export function statedApplicantCountries(block: ValidJobPostingBlock): string[] {
  const raw = block.applicantLocationRequirements;
  const nodes = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const out: string[] = [];
  for (const node of nodes) {
    if (!isRecord(node) || node["@type"] !== "Country") continue;
    const name = typeof node.name === "string" ? node.name.trim() : "";
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Shares `hasUsableAddress` with `mapWorkType` — see that function's header
 * for why the test lives in one place rather than being re-derived here.
 *
 * A TELECOMMUTE posting with no address used to be stored as a bare "Remote" even when the source stated the country
 * (Workable's `applicantLocationRequirements`, e.g. Country "Nigeria" in the real captured fixture), and a bare "Remote"
 * cannot produce valid JobPosting markup. It is now "Remote, Nigeria" — the shape `parseJobLocation` already reads — or
 * "Remote, A; Remote, B" for several. When the source states none it stays "Remote": no "Worldwide", no guess. */
export function formatLocation(block: ValidJobPostingBlock): string | undefined {
  const parts = usableAddressParts(block);
  if (parts.length === 0) {
    if (block.jobLocationType !== "TELECOMMUTE") return undefined;
    const countries = statedApplicantCountries(block);
    return countries.length > 0 ? countries.map((c) => `Remote, ${c}`).join("; ") : "Remote";
  }
  return parts.join(", ");
}

/**
 * The location the row's IDENTITY is computed from. Identical to `formatLocation` except that stating a country for a
 * remote posting does not change it: `dedup_fingerprint` is what an upsert uses to UPDATE a row rather than create one
 * (dedup.ts), so enriching "Remote" to "Remote, South Africa" must not mint a new identity — that would close every
 * live remote Workable row on the next run and re-open it under a new id, losing saves and Tracker links.
 */
function identityLocation(block: ValidJobPostingBlock): string | undefined {
  if (usableAddressParts(block).length === 0 && block.jobLocationType === "TELECOMMUTE") return "Remote";
  return formatLocation(block);
}

function toNormalizedJobPosting(
  block: ValidJobPostingBlock,
  fallbackUrl: string,
  sourceLabel: string,
): NormalizedJobPosting {
  const description = block.description ? stripHtml(block.description) : "";
  const location = formatLocation(block);
  const companyName = block.hiringOrganization.name;
  const externalUrl = block.url ?? fallbackUrl;
  const salary = mapBaseSalary(block.baseSalary);

  return {
    title: block.title,
    companyName,
    companyLogoUrl: block.hiringOrganization.logo,
    location: normalizeLocation(location),
    workType: mapWorkType(block),
    employmentType: mapEmploymentType(block.employmentType),
    seniority: inferJobSeniority(block.title),
    description,
    structuredJd: extractStructuredJd(description),
    externalUrl,
    externalSource: schemaOrgSourceKey(sourceLabel),
    postedAt: block.datePosted ?? new Date().toISOString(),
    dedupFingerprint: computeDedupFingerprint(companyName, block.title, identityLocation(block)),
    expiresAt: mapValidThrough(block.validThrough),
    salaryMin: salary?.min,
    salaryMax: salary?.max,
    salaryCurrency: salary?.currency,
    salaryUnit: salary?.unit,
  };
}

/** A listing page's `ItemList` JSON-LD, if present — schema.org's standard
 * way to enumerate "here are the items on this page" without embedding each
 * item's full markup inline. Both Fuzu and Workable emit this shape on their
 * search/listing pages, linking out to each job's own detail page (which
 * carries the actual `JobPosting` block) rather than repeating it inline. */
function extractItemListUrls(nodes: unknown[]): string[] {
  const urls: string[] = [];
  for (const node of nodes) {
    if (!isRecord(node) || node["@type"] !== "ItemList") continue;
    const items = Array.isArray(node.itemListElement) ? node.itemListElement : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const url = typeof item.url === "string" ? item.url : isRecord(item.item) ? item.item.url : undefined;
      if (typeof url === "string") urls.push(url);
    }
  }
  return urls;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Fetches a schema.org/JobPosting source: either a listing page whose
 * `ItemList` JSON-LD links out to individual job pages (Fuzu, Workable —
 * see `sources.config.ts` for the verified source this ships with), or a
 * page that carries `JobPosting` blocks directly. Both shapes are handled
 * from the same entry point so a future single-employer careers page (no
 * `ItemList` indirection) works without a second code path.
 *
 * Never throws on a single bad listing or a single bad job page — logs and
 * skips, per the contract-drift guard above. Only throws if the top-level
 * listing URL itself is unreachable, same failure mode as
 * `fetchGreenhouseJobs`/`fetchLeverJobs` when their board 404s.
 */
export async function fetchSchemaOrgJobs(
  listingUrl: string,
  sourceLabel: string,
): Promise<{ jobs: NormalizedJobPosting[]; skipped: SkipReason[] }> {
  const listingHtml = await fetchHtml(listingUrl);
  const listingNodes = extractJsonLdNodes(listingHtml);

  const directPostings = listingNodes.filter(
    (n) => isRecord(n) && n["@type"] === "JobPosting",
  );
  const linkedUrls = extractItemListUrls(listingNodes).slice(0, MAX_JOBS_PER_LISTING);

  const skipped: SkipReason[] = [];
  const jobs: NormalizedJobPosting[] = [];

  for (const raw of directPostings) {
    const validated = validateJobPosting(raw);
    if ("error" in validated) {
      skipped.push({ url: listingUrl, reason: validated.error });
      continue;
    }
    jobs.push(toNormalizedJobPosting(validated, listingUrl, sourceLabel));
  }

  const detailResults = await mapWithConcurrency(linkedUrls, DETAIL_FETCH_CONCURRENCY, async (jobUrl) => {
    try {
      const html = await fetchHtml(jobUrl);
      const nodes = extractJsonLdNodes(html);
      const postings = nodes.filter((n) => isRecord(n) && n["@type"] === "JobPosting");
      if (postings.length === 0) {
        return { skip: { url: jobUrl, reason: "no JobPosting JSON-LD block on the linked page" } };
      }
      const validated = validateJobPosting(postings[0]);
      if ("error" in validated) return { skip: { url: jobUrl, reason: validated.error } };
      return { job: toNormalizedJobPosting(validated, jobUrl, sourceLabel) };
    } catch (err) {
      return { skip: { url: jobUrl, reason: err instanceof Error ? err.message : String(err) } };
    }
  });

  for (const result of detailResults) {
    if (result.job) jobs.push(result.job);
    else if (result.skip) skipped.push(result.skip);
  }

  if (skipped.length > 0) {
    console.warn(
      `[schema-org:${sourceLabel}] skipped ${skipped.length}/${directPostings.length + linkedUrls.length} listings:`,
      skipped,
    );
  }

  return { jobs, skipped };
}
