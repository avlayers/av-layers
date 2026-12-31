import { HOUR_MS } from '@av/contracts/time';
import { pathToFileURL } from 'node:url';
import { getProduct } from '@av/contracts/models';
import { LEGACY_STARS, manifestV5Schema, RETENTION_DAYS, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { HISTORY_FIRST_MONTH } from '@av/contracts/history';
import { publishedVariant } from '../apps/api/src/published-variant.js';

/**
 * Compatibility code kept for published builds, and how to tell a build still needs it. API code may go once no retained
 * build needs it. Code that reads a build on the device (`device: true`) also serves offline packs, which keep a build
 * an hour past its last forecast hour (`keptUntil`), after the API has dropped it. Device code also reads the kept runs
 * of past days (`/v1/history`), which never expire, so it stays while one of them needs it.
 */
const STORM_FALLBACKS = 'no-storm-level fallbacks: @av/windgram meteogram and point-windgram, preview site-hazards and star-hazards';
type Capability = { id: string; code: string } & (
  | { device: true; uses: (build: Reading) => boolean }
  | { device: false; uses: (build: Classified) => boolean });
const CAPABILITIES: readonly Capability[] = [
  ...LEGACY_STARS.map((variant): Capability => ({ id: `star ${variant} descriptors`, device: false,
    code: 'published-variant.ts, contracts LegacyStar', uses: b => b.star === variant })),
  { id: 'star < v8 wind checks', code: 'packages/client/src/client-assessment.ts WIND_CHECKS_STAR_METHOD_VERSION', device: true,
    uses: b => b.star !== undefined && Number(b.star.slice(1)) < 8 },
  { id: 'star < v13 low-cloud check', code: 'packages/client/src/client-assessment.ts LOW_CLOUD_CHECK_STAR_METHOD_VERSION', device: true,
    uses: b => b.star !== undefined && Number(b.star.slice(1)) < 13 },
  { id: 'star < v19 cautions and 44 km/h gust hazard', code: 'packages/client/src/client-assessment.ts v19Cautions', device: true,
    uses: b => b.star !== undefined && Number(b.star.slice(1)) < 19 },
  { id: 'clearance v2 fallback', code: 'published-variant.ts legacyClearance', device: false, uses: b => b.legacyClearance },
  { id: 'earlier cloud support caveat', code: 'published-variant.ts LEGACY_CLOUD_SUPPORT', device: false, uses: b => b.legacyCloudSupport },
  { id: 'storm-level v1 descriptors', code: 'published-variant.ts legacyStormLevel, contracts legacyStormLevelMethod', device: false, uses: b => b.legacyStormLevel === 'v1' },
  { id: 'no storm level', code: STORM_FALLBACKS, device: true, uses: b => !b.stormLevel }
];

/** What device code reads of a build: its star method version (`v19`) and whether it has a storm level. */
interface Reading {
  model: string;
  buildId: string;
  star?: string;
  stormLevel: boolean;
}
interface Classified extends Reading {
  expiresAt: string;
  /** An hour after the last forecast hour: when an offline pack stops holding the build (`keptUntil`). */
  packsUntil: string;
  /** Batch revision that wrote it. */
  writer: string;
  legacyClearance: boolean;
  legacyCloudSupport: boolean;
  legacyStormLevel?: 'v1';
}

/** One retained build's compatibility needs; throws when the current API would not read it. */
export function classify(manifest: ManifestV5, product: ProductDefinition | undefined = getProduct(manifest.model)): Classified {
  if (!product) throw new Error(`${manifest.model}: model is not admitted`);
  const variant = publishedVariant(manifest, product);
  if (!variant) throw new Error(`${manifest.model} ${manifest.buildId}: descriptors match no variant this checkout reads; run from the deployed revision or later`);
  const lastHour = Math.max(...manifest.frames.map(frame => Date.parse(frame.validTime)));
  return {
    ...reading(manifest), expiresAt: manifest.expiresAt, packsUntil: new Date(lastHour + HOUR_MS).toISOString(), writer: manifest.recipe.sourceRevision.slice(0, 8),
    legacyClearance: variant.legacyClearance, legacyCloudSupport: variant.legacyCloudSupport, ...variant.legacyStormLevel && { legacyStormLevel: variant.legacyStormLevel }, ...variant.star && { star: variant.star }
  };
}

/** A kept run's needs, read from its descriptors: the API checks them against a variant for live builds only. */
export function readKept(manifest: ManifestV5): Reading {
  const star = /-(v\d+)$/.exec(manifest.descriptors.layers['star-rating']?.methodId ?? '')?.[1];
  return { ...reading(manifest), ...star && { star } };
}
const reading = (manifest: ManifestV5) => ({ model: manifest.model, buildId: manifest.buildId, stormLevel: manifest.surfaces.some(surface => surface.layers.includes('storm-level')) });

/**
 * Per capability: the retained builds that use it, the revision that wrote the newest of them, and when its code can go: `null` now, `'newest'` while
 * a model's newest build uses it, else the last such build's expiry, for device code the later of that and its packs'
 * end. A device row no retained build uses can go `packDays` after it first reads so: an expired build's packs outlive
 * its expiry by up to the longest forecast less the retention period. Device code a kept run uses stays (`'past days'`).
 */
export function matrix(builds: readonly Classified[], packDays: number, latestBuildIds: ReadonlyMap<string, string> = new Map(), kept: readonly Reading[] = []) {
  const latest = (values: string[]) => new Date(Date.parse(values.reduce((a, b) => Date.parse(a) > Date.parse(b) ? a : b))).toISOString();
  const newestByModel = new Map<string, Classified>();
  for (const build of builds) if (build.buildId > (newestByModel.get(build.model)?.buildId ?? '')) newestByModel.set(build.model, build);
  const active = builds.filter(build => newestByModel.get(build.model) === build || latestBuildIds.get(build.model) === build.buildId);
  return CAPABILITIES.map(({ id, code, device, uses }) => {
    const using = builds.filter(uses), past = device ? [...new Set(kept.filter(uses).map(run => run.model))].sort() : [];
    const until = past.length ? 'past days' : !using.length ? null : active.some(uses) ? 'newest'
      : latest(using.flatMap(build => device ? [build.expiresAt, build.packsUntil] : [build.expiresAt]));
    return { id, code, device, until, past, builds: using.length, models: [...new Set(using.map(build => build.model))].sort(),
      lastWriter: using.reduce<Classified | undefined>((a, b) => a && a.buildId > b.buildId ? a : b, undefined)?.writer ?? '', packDays };
  });
}

export interface CatalogModel {
  model: string;
  available: boolean;
  error?: string;
  latestBuildId?: string;
}

export function packDaysFor(models: readonly Pick<CatalogModel, 'model'>[]): number {
  const longest = Math.max(0, ...models.map(({ model }) => getProduct(model)?.frameHours.at(-1) ?? 0));
  return Math.max(0, Math.ceil((longest + 1) / 24 - RETENTION_DAYS));
}

export function parseApiBase(args: readonly string[], env: Readonly<{ AV_API_BASE?: string }> = process.env): string {
  let raw: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--api') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--api requires a URL');
      raw = next;
      i++;
    } else if (arg.startsWith('--api=')) {
      raw = arg.slice('--api='.length);
      if (!raw) throw new Error('--api requires a URL');
    }
  }
  const base = (raw ?? env.AV_API_BASE)?.replace(/\/$/, '');
  if (!base) throw new Error('Set --api <url> or AV_API_BASE');
  return base;
}

async function json(url: string, missing?: 'skip'): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (missing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export async function collectBuilds(
  base: string,
  fetchJson: (url: string, missing?: 'skip') => Promise<unknown> = json
): Promise<{ models: CatalogModel[]; builds: Classified[]; idle: string[]; latestBuildIds: Map<string, string>; kept: Reading[] }> {
  const catalog = await fetchJson(`${base}/v1/catalog`) as { models: CatalogModel[] };
  const builds: Classified[] = [], idle: string[] = [], latestBuildIds = new Map<string, string>();
  for (const entry of catalog.models) {
    if (!entry.available) {
      if (entry.error === 'publication-unavailable') {
        idle.push(entry.model);
        continue;
      }
      if (entry.error !== 'not-retained') {
        throw new Error(`${entry.model}: catalog unavailable (${entry.error ?? 'unknown error'})`);
      }
    } else if (entry.latestBuildId) {
      latestBuildIds.set(entry.model, entry.latestBuildId);
    }
    const runs = await fetchJson(`${base}/v1/models/${entry.model}/runs`) as { retained: { buildId: string }[] };
    if (!entry.available && runs.retained.length === 0) {
      idle.push(entry.model);
      continue;
    }
    for (const { buildId } of runs.retained) {
      const manifest = await fetchJson(`${base}/v1/models/${entry.model}/runs/${buildId}`, 'skip');
      if (manifest !== undefined) builds.push(classify(manifestV5Schema.parse(manifest))); // undefined: expired since listed
    }
  }
  const kept: Reading[] = [];
  for (const { model } of catalog.models) {
    const run = await firstKept(base, model, fetchJson);
    if (run) kept.push(readKept(manifestV5Schema.parse(run)));
  }
  return { models: catalog.models, builds, idle, latestBuildIds, kept };
}

/**
 * The manifest of a model's oldest kept run, which has its oldest format; undefined when none is kept or the API has no
 * history route. Listed by month: without one the route lists only its last days.
 */
async function firstKept(base: string, model: string, fetchJson: (url: string, missing?: 'skip') => Promise<unknown>): Promise<unknown> {
  type Listed = { first?: string; runs: { buildId: string }[] } | undefined;
  const list = (month: string) => fetchJson(`${base}/v1/history/${model}/runs?month=${month}`, 'skip') as Promise<Listed>;
  let listed = await list(HISTORY_FIRST_MONTH);
  if (listed?.runs.length === 0 && listed.first) listed = await list(listed.first.slice(0, 7));
  const buildId = listed?.runs[0]?.buildId;
  if (buildId === undefined) return undefined;
  // A run withdrawn since listed: the next one may have a newer format, so the oldest is unknown.
  return await fetchJson(`${base}/v1/history/${model}/runs/${buildId}`, 'skip') ?? Promise.reject(new Error(`${model} ${buildId}: kept run withdrawn since listed; run again`));
}

async function main(args: string[]) {
  if (args.includes('--help')) {
    console.log('Usage: pnpm release:matrix [--api <url> | --api=<url>]\nLists the compatibility code that retained builds still need, and when each can go.\n--api defaults to AV_API_BASE.');
    return;
  }
  const base = parseApiBase(args);
  const { models, builds, idle, latestBuildIds, kept } = await collectBuilds(base);
  const rows = matrix(builds, packDaysFor(models), latestBuildIds, kept);
  console.log(`${builds.length} retained builds and the first kept run of ${kept.length} models on ${base}, ${new Date().toISOString()}${idle.length ? `; nothing published for ${idle.join(', ')}` : ''}\n`);
  console.log('| Capability | Retained builds using it | Models | Past days need it | Last writer | Code can go | Code |\n| --- | ---: | --- | --- | --- | --- | --- |');
  for (const row of rows) {
    const until = row.until === 'past days' ? 'a past day uses it' : row.until === 'newest' ? 'a newest build uses it' : row.until !== null ? `after ${row.until}`
      : row.device ? `${row.packDays} days after this first reads so` : 'now';
    console.log(`| ${row.id} | ${row.builds} | ${row.models.join(', ')} | ${row.past.join(', ')} | ${row.lastWriter} | ${until} | ${row.code} |`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
