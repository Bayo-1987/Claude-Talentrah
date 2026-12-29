import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { fetchGreenhouseJobs } from "./sources/greenhouse";
import { fetchLeverJobs } from "./sources/lever";
import { fetchWorkableJobs } from "./sources/workable";
import { fetchSchemaOrgJobs } from "./sources/schema-org";
import { JOB_SOURCES } from "./sources.config";
import { disambiguateFingerprint } from "./dedup";
import { externalSourceKey } from "./types";
import { isPastClosingDate } from "./posting-open";
import { enrichThinPostings } from "./enrich-thin";
import { isFeatureEnabled } from "@/lib/flags/read";
import { chunkInList } from "@/lib/supabase/in-list";
import type { JobSourceConfig, NormalizedJobPosting } from "./types";

export const JOB_SUPERSESSION_FLAG = "job_supersession";

export interface IngestSourceResult {
  source: string;
  /** Board token for greenhouse/lever, listing URL for schema-org — whatever
   * identifies *which* configured source this result is for. */
  identifier: string;
  fetched: number;
  upserted: number;
  closed: number;
  /**
   * Postings in this fetch whose canonical key collided with another's and
   * were given a disambiguated fingerprint so both survive. Zero is the
   * expected value; a non-zero one means the source is publishing several
   * requisitions that look identical on company + title + location.
   *
   * Surfaced because the previous behaviour was to drop them silently and
   * still report `upserted` as if nothing had happened — the count looked
   * right no matter how many apply links had been lost.
   */
  collided?: number;
  /**
   * True when the freshness sweep was deliberately NOT run because the fetch
   * returned zero postings while the source still had open ones.
   *
   * Not an error and not a failure — but it does mean this source may now be
   * serving postings that are no longer live, so it must be visible in the
   * summary rather than inferred from `closed: 0`, which is also what a
   * perfectly healthy run looks like.
   */
  closureSkipped?: boolean;
  /** Present only when above zero: fetched postings whose stated closing date has already passed. None is inserted or reopened; an open row of theirs is closed. */
  pastDate?: number;
  /** schema-org only: listings that were fetched but couldn't be mapped
   * (missing hiringOrganization, unparseable JSON-LD, etc.) — see
   * sources/schema-org.ts's contract-drift guard. Not a failure: the rest of
   * the batch still ingests normally. */
  skipped?: number;
  error?: string;
}

async function fetchSource(
  config: JobSourceConfig,
): Promise<{ jobs: NormalizedJobPosting[]; skipped?: number }> {
  if (config.source === "greenhouse") {
    return { jobs: await fetchGreenhouseJobs(config.token, config.companyName) };
  }
  if (config.source === "lever") {
    return { jobs: await fetchLeverJobs(config.token, config.companyName) };
  }
  if (config.source === "workable") {
    return { jobs: await fetchWorkableJobs(config.token, config.companyName) };
  }
  const { jobs, skipped } = await fetchSchemaOrgJobs(config.url, config.label);
  return { jobs, skipped: skipped.length };
}

function configIdentifier(config: JobSourceConfig): string {
  return config.source === "schema-org" ? config.url : config.token;
}

/**
 * Runs ingestion for every configured source. Not part of any user-facing
 * request path (build-prompt §8's "aggregation pipeline runs as background
 * jobs" requirement) — call this from a scheduled trigger (see
 * src/app/api/admin/ingest-jobs/route.ts, meant for Vercel Cron once
 * deployed) or on demand.
 */
export async function ingestAllSources(): Promise<IngestSourceResult[]> {
  const supabase = createServiceRoleClient();
  const results: IngestSourceResult[] = [];
  /** Companies whose postings this run fetched or closed — the scope supersession is re-evaluated over (0202). */
  const touchedCompanies = new Set<string>();

  for (const config of JOB_SOURCES) {
    try {
      const { jobs: fetchedJobs, skipped: skippedCount } = await fetchSource(config);

      /*
       * Two postings in one fetch cannot share a fingerprint — ON CONFLICT DO
       * UPDATE can't touch the same row twice in one command. This used to be
       * resolved by `new Map(...)`, which is last-one-wins: every colliding
       * posting but one was discarded, silently, including its `external_url`.
       * That URL is the apply link, so the cost of a collision was a real job
       * the seeker could see but never reach.
       *
       * Now they are disambiguated instead of dropped. See
       * `disambiguateFingerprint` for why that is safe for cross-source dedup
       * and what it trades away.
       */
      const { jobs, collided } = resolveFingerprintCollisions(fetchedJobs);
      for (const job of jobs) touchedCompanies.add(job.companyName);
      if (collided > 0) {
        console.warn(
          `[ingest:${config.source}/${configIdentifier(config)}] ${collided} posting(s) shared a canonical ` +
            `key (company+title+location) with another in the same fetch and were disambiguated by URL. ` +
            `Previously these were dropped silently.`,
        );
      }

      /*
       * EXPIRED-AT-READ (owner decision, 28 Dec 2026): an import does not reopen a job past its date. A posting whose stated date has already passed is left out of the
       * upsert, which writes `status: "open"`: it is neither inserted nor reopened, and a closed row keeps its `closed_at`, so deletion timing does not move. One whose
       * source now states a LATER date (or none) goes through the upsert as before. They stay in `jobs`, so the freshness sweep below still counts them as seen.
       */
      const fetchedAt = Date.now();
      const past = new Map(jobs.filter((job) => isPastClosingDate(job.expiresAt ?? null, fetchedAt)).map((job) => [job.dedupFingerprint, job.expiresAt!]));
      const pastDate = past.size > 0 ? { pastDate: past.size } : {};

      const rows = jobs.filter((job) => !past.has(job.dedupFingerprint)).map((job) => ({
        source_type: "external" as const,
        organization_id: null,
        title: job.title,
        company_name: job.companyName,
        company_logo_url: job.companyLogoUrl ?? null,
        location: job.location ?? null,
        work_type: job.workType ?? null,
        employment_type: job.employmentType ?? null,
        seniority: job.seniority ?? null,
        description: job.description,
        structured_jd: JSON.parse(JSON.stringify(job.structuredJd)),
        external_url: job.externalUrl,
        external_source: job.externalSource,
        status: "open" as const,
        posted_at: job.postedAt,
        last_checked_at: new Date().toISOString(),
        dedup_fingerprint: job.dedupFingerprint,
        // A source-stated fact, not a commitment this pipeline makes — see
        // src/lib/jobs/expiry.ts for why populating this does NOT make an
        // external posting eligible for date-based closure. Every row in
        // this batch carries the same key set (present or null, never
        // conditionally omitted), which is what keeps this upsert from
        // reproducing the scholarship pipeline's mixed-shape incident,
        // where a conditionally-omitted key on some rows of one bulk upsert
        // forced NULL onto the same column for every other row in the batch.
        expires_at: job.expiresAt ?? null,
        // Stated when the source gave a validThrough; with no date there is nothing to state. Same key on every row of the batch, like expires_at above.
        expires_at_source: job.expiresAt ? "stated" : null,
        salary_min: job.salaryMin ?? null,
        salary_max: job.salaryMax ?? null,
        salary_currency: job.salaryCurrency ?? null,
        salary_unit: job.salaryUnit ?? null,
      }));

      let upserted = 0;
      if (rows.length > 0) {
        const { error, count } = await supabase
          .from("job_postings")
          .upsert(rows, { onConflict: "dedup_fingerprint", count: "exact" });
        if (error) throw error;
        upserted = count ?? rows.length;
      }

      /*
       * Freshness: anything from this source we didn't just see is stale.
       *
       * SCOPE. Greenhouse/Lever are single-company boards, so scoping by the
       * static `config.companyName` is exactly right. A schema-org source has
       * no single company — one listing URL can span many hiring organisations
       * — so it scopes to the source instead, via `externalSourceKey`.
       *
       * THE EMPTY-FETCH GUARD. "Anything I did not just see" means
       * *everything* when the fetch returned nothing, so a board answering 200
       * with an empty array — a deploy, a rate limit answered politely, a
       * markup change on a listing page — used to close every posting for that
       * source. The next run reopens them, so the damage is a window rather
       * than permanent, but during it the feed is missing real jobs and
       * nothing said so. This was documented in a comment here for months
       * pointing at a brief that does not exist in this repo, which is a fair
       * part of why it stayed unfixed.
       *
       * The rule is ANY, not a threshold. "Refuse to close when the fetch is
       * empty but open postings exist" — deliberately not "…but MANY open
       * postings exist", because the two cases a threshold would try to
       * separate are not actually distinguishable from here. A source that
       * genuinely emptied and a source that glitched both return zero, and the
       * only difference is what we already hold. Withholding closure when we
       * hold one posting costs one stale listing until the next run; picking a
       * threshold to close it faster buys nothing and adds a number nobody can
       * justify. A source that is *supposed* to be empty simply has nothing
       * open, hits the `openBefore === 0` branch, and is a silent no-op.
       *
       * An empty fetch is not evidence. A non-empty one is: normal turnover —
       * two postings become one — still closes the one that went away, because
       * the source affirmatively told us what is live.
       */
      const sourceKey = externalSourceKey(config);
      let closureSkipped = false;

      if (jobs.length === 0) {
        let openQuery = supabase
          .from("job_postings")
          .select("id", { count: "exact", head: true })
          .eq("external_source", sourceKey)
          .eq("status", "open");
        if (config.source !== "schema-org") {
          openQuery = openQuery.eq("company_name", config.companyName);
        }
        const { count: openBefore, error: openError } = await openQuery;
        if (openError) throw openError;

        if ((openBefore ?? 0) > 0) {
          closureSkipped = true;
          console.warn(
            `[ingest:${config.source}/${configIdentifier(config)}] fetch returned 0 postings while ` +
              `${openBefore} are still open — SKIPPING the freshness sweep. An empty response is not ` +
              `evidence those jobs ended. This source may now be serving stale postings; if it repeats ` +
              `across runs, the source itself needs looking at.`,
          );
          results.push({
            source: config.source,
            identifier: configIdentifier(config),
            fetched: 0,
            upserted,
            closed: 0,
            collided,
            closureSkipped: true,
            skipped: skippedCount,
            ...pastDate,
          });
          continue;
        }
      }

      /*
       * INVERTED, not a `.not("dedup_fingerprint", "in", ...)` over every
       * fingerprint this run just fetched. That embeds the whole seen-list in
       * one request's query string, which grows with the SOURCE's size and
       * has no ceiling — Moniepoint alone is past 100 open postings and only
       * grows, and a filter value has to fit in one URL. Stage 2 (moving CI
       * onto a stack that replays ingest against a source shaped like
       * production, not a handful of fixtures) is what surfaced this as a
       * real ceiling rather than a theoretical one.
       *
       * Fetching the currently-open rows for this source and diffing in JS
       * inverts which list has to fit in a query: the SELECT below carries no
       * fingerprint list at all (bounded by the two `.eq()`s alone,
       * regardless of source size), and the UPDATE that follows is scoped by
       * `.in("id", staleIds)` — normally a handful of ids (the postings that
       * disappeared this run), not the hundreds still open. `staleIds` is
       * still chunked before the UPDATE as defence in depth: a source's
       * first run, or one that goes from fully-populated to empty between
       * runs, could in principle produce a stale list large enough to repeat
       * the same problem this replaces.
       */
      let openQueryForClose = supabase
        .from("job_postings")
        .select("id, dedup_fingerprint, company_name")
        // `externalSourceKey`, not `config.source` — for schema-org that is
        // `schema-org:<label>`, the same value the fetcher wrote. Matching on
        // the bare discriminator here scoped every schema-org config to the
        // same set of rows, so a second source closed the first's postings
        // (and vice versa) on every run. See types.ts for the full note.
        .eq("external_source", sourceKey)
        .eq("status", "open");
      if (config.source !== "schema-org") {
        openQueryForClose = openQueryForClose.eq("company_name", config.companyName);
      }
      const { data: openRows, error: openRowsError } = await openQueryForClose;
      if (openRowsError) throw openRowsError;

      const seenFingerprints = new Set(jobs.map((j) => j.dedupFingerprint));
      const staleIds = (openRows ?? [])
        .filter((row) => !seenFingerprints.has(row.dedup_fingerprint))
        .map((row) => row.id);
      // A keeper that closes can leave a sibling as the only open copy; that sibling's company must be re-evaluated.
      for (const row of openRows ?? []) {
        if (!seenFingerprints.has(row.dedup_fingerprint)) touchedCompanies.add(row.company_name);
      }

      let closed = 0;
      // Still listed, but now past its date, and the row is still open: close it and record the date the source states. One row at a time, because each has its own date.
      for (const row of openRows ?? []) {
        const expiresAt = past.get(row.dedup_fingerprint);
        if (expiresAt === undefined) continue;
        const at = new Date().toISOString();
        const { data: closedRows, error: closeError } = await supabase
          .from("job_postings")
          .update({ status: "closed", closed_at: at, last_checked_at: at, expires_at: expiresAt, expires_at_source: "stated" })
          .eq("id", row.id)
          .eq("status", "open")
          .select("id");
        if (closeError) throw closeError;
        closed += closedRows?.length ?? 0;
        touchedCompanies.add(row.company_name);
      }
      for (const batch of chunkInList(staleIds)) {
        const { data: closedRows, error: closeError } = await supabase
          .from("job_postings")
          // closed_at (0102): this is one of five places `status` can become
          // 'closed', and the 30-day deletion job (posting-deletion.ts)
          // thresholds on this column, not on last_checked_at — see 0102's
          // migration header for why last_checked_at means something
          // different depending which closure path set it.
          .update({
            status: "closed",
            last_checked_at: new Date().toISOString(),
            closed_at: new Date().toISOString(),
          })
          .in("id", batch)
          .select("id");
        if (closeError) throw closeError;
        closed += closedRows?.length ?? 0;
      }

      results.push({
        source: config.source,
        identifier: configIdentifier(config),
        fetched: jobs.length,
        upserted,
        closed,
        collided,
        closureSkipped,
        skipped: skippedCount,
        ...pastDate,
      });
    } catch (err) {
      results.push({
        source: config.source,
        identifier: configIdentifier(config),
        fetched: 0,
        upserted: 0,
        closed: 0,
        error:
          err instanceof Error
            ? err.message
            : (() => {
                try {
                  return JSON.stringify(err);
                } catch {
                  return String(err);
                }
              })(),
      });
    }
  }

  /*
   * S12 (b), migration 0202 — after every source has been upserted and swept, hide same-location duplicates: the
   * freshest of each group of open external postings with the same company, title, location and description stays;
   * the others get `superseded_by`/`superseded_at` and vanish from every public read. Nothing is deleted and no status
   * changes, so ingestion's reopen path cannot undo it: an upsert that touches a superseded row leaves both columns
   * alone (they are not in the upsert's column list), and the next pass re-evaluates the whole table.
   *
   * Gated on the `job_supersession` flag, which migration 0202 creates OFF: marking rows is a production write that
   * waits for a reviewed dry run (`select * from job_supersession_plan()`). Wrapped like the enrichment below so a
   * failure here can never take the ingest run itself down.
   */
  try {
    if (touchedCompanies.size > 0 && (await isFeatureEnabled(JOB_SUPERSESSION_FLAG))) {
      // Scoped to the companies this run touched: bounded work, and the groups are per company so none is split.
      const { data, error } = await supabase.rpc("apply_job_supersession", { p_companies: [...touchedCompanies] });
      if (error) throw error;
      const row = data?.[0];
      console.info(`[ingest:supersession] superseded ${row?.superseded ?? 0}, restored ${row?.restored ?? 0}`);
    }
  } catch (err) {
    console.error("[ingest:supersession] run failed", err);
  }

  /*
   * Stage 8 Step 1b (docs/stage8-match-accuracy.md, src/lib/jobs/enrich-
   * thin.ts) — runs once per ingest run, across every source's postings
   * together, not per-source, because the per-run CAP it enforces has to be
   * a single shared budget regardless of which source produced a given thin
   * posting. Gated behind the `ingest_llm_enrichment` feature flag, which is
   * OFF: `enrichThinPostings` returns immediately without touching
   * job_postings when the flag is off, so this call is inert today. Wrapped
   * so a future failure in enrichment (a provider outage, a bad response)
   * can never take down the ingest run itself — this feature is additive,
   * never load-bearing for ingest succeeding.
   */
  try {
    const enrichment = await enrichThinPostings();
    if (enrichment.enabled) {
      console.info(
        `[ingest:llm-enrichment] attempted ${enrichment.attempted}, enriched ${enrichment.enriched}` +
          (enrichment.errors.length > 0 ? `, ${enrichment.errors.length} error(s)` : ""),
      );
    }
  } catch (err) {
    console.error("[ingest:llm-enrichment] run failed", err);
  }

  return results;
}

/**
 * Keeps every posting in a fetch, giving a unique fingerprint to any that
 * collide on the canonical company+title+location key.
 *
 * Returns the collision count so the caller can report it. The first posting
 * with a given fingerprint keeps it unchanged, so the common case — no
 * collisions — produces byte-identical fingerprints to before this existed and
 * no row churn on the next ingest.
 */
function resolveFingerprintCollisions(fetched: NormalizedJobPosting[]): {
  jobs: NormalizedJobPosting[];
  collided: number;
} {
  const seen = new Set<string>();
  const jobs: NormalizedJobPosting[] = [];
  let collided = 0;

  for (const job of fetched) {
    if (!seen.has(job.dedupFingerprint)) {
      seen.add(job.dedupFingerprint);
      jobs.push(job);
      continue;
    }

    const unique = disambiguateFingerprint(job.dedupFingerprint, job.externalUrl);
    if (seen.has(unique)) {
      // Same canonical key AND the same URL — genuinely the same posting listed
      // twice by the source. Nothing is lost by keeping one.
      continue;
    }
    seen.add(unique);
    jobs.push({ ...job, dedupFingerprint: unique });
    collided++;
  }

  return { jobs, collided };
}
