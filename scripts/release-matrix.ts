import { pathToFileURL } from 'node:url';
import { getProduct } from '@av/contracts/models';
import { LEGACY_CONVERGENCES, LEGACY_STARS, manifestV5Schema, RETENTION_DAYS, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { EARLIER_COVERAGE_IDS, publishedVariant } from '../apps/api/src/published-variant.js';

/**
 * Compatibility code kept for published builds, and how to tell a build still needs it. API code may go once no retained
 * build needs it. Code that reads a build on the device (`device: true`) also serves offline packs, which keep a build
 * an hour past its last forecast hour (`keptUntil`), after the API has dropped it.
 */
const STORM_FALLBACKS = 'CAPE-with-rain storm fallbacks: @av/windgram meteogram and point-windgram, preview site-hazards and star-hazards';
const CAPABILITIES: readonly { id: string; code: string; device: boolean; uses: (build: Classified) => boolean }[] = [
  // Convergence before v2 publishes method version 1, which the client reads as whole motion (`isWholeMotionConvergence`).
  ...LEGACY_CONVERGENCES.map(variant => ({ id: `convergence ${variant} descriptors`, device: variant !== 'v2',
    code: `published-variant.ts, contracts LegacyConvergence${variant !== 'v2' ? '; isWholeMotionConvergence in @av/client and preview registry' : ''}`,
    uses: (b: Classified) => b.convergence === variant })),
  ...LEGACY_STARS.map(variant => ({ id: `star ${variant} descriptors`, device: false,
    code: 'published-variant.ts, contracts LegacyStar', uses: (b: Classified) => b.star === variant })),
  { id: 'earlier method ids', code: 'published-variant.ts earlierMethodIds', device: false, uses: b => b.earlierMethods.length > 0 },
  { id: 'earlier coverage ids', code: 'published-variant.ts EARLIER_COVERAGE_IDS', device: false, uses: b => b.earlierCoverage },
  { id: 'lift palette rasters', code: 'lift raster tiles route and readers (#310)', device: true, uses: b => b.liftRaster },
  { id: 'no storm level', code: STORM_FALLBACKS, device: true, uses: b => !b.stormLevel }
];

interface Classified {
  model: string;
  buildId: string;
  expiresAt: string;
  /** An hour after the last forecast hour: when an offline pack stops holding the build (`keptUntil`). */
  packsUntil: string;
  /** Batch revision that wrote it. */
  writer: string;
  convergence?: string;
  star?: string;
  earlierMethods: string[];
  earlierCoverage: boolean;
  liftRaster: boolean;
  stormLevel: boolean;
}

/** One retained build's compatibility needs; throws when the current API would not read it. */
export function classify(manifest: ManifestV5, product: ProductDefinition | undefined = getProduct(manifest.model)): Classified {
  if (!product) throw new Error(`${manifest.model}: model is not admitted`);
  const variant = publishedVariant(manifest, product);
  if (!variant) throw new Error(`${manifest.model} ${manifest.buildId}: descriptors match no variant this checkout reads; run from the deployed revision or later`);
  const lastHour = Math.max(...manifest.frames.map(frame => Date.parse(frame.validTime)));
  return {
    model: manifest.model, buildId: manifest.buildId, expiresAt: manifest.expiresAt, packsUntil: new Date(lastHour + 3_600_000).toISOString(), writer: manifest.recipe.sourceRevision.slice(0, 8),
    ...variant.convergence && { convergence: variant.convergence }, ...variant.star && { star: variant.star }, earlierMethods: variant.earlierMethods,
    earlierCoverage: manifest.surfaces.some(surface => EARLIER_COVERAGE_IDS[product.coverageId]?.includes(surface.coverage.id)),
    liftRaster: manifest.artifacts.some(artifact => artifact.layer.startsWith('usable-lift-')),
    stormLevel: manifest.surfaces.some(surface => surface.layers.includes('storm-level'))
  };
}

/**
 * Per capability: the retained builds that use it, the revision that wrote the newest of them, and when its code can go: `null` now, `'newest'` while
 * a model's newest build uses it, else the last such build's expiry, for device code the later of that and its packs'
 * end. A device row no retained build uses can go `packDays` after it first reads so: an expired build's packs outlive
 * its expiry by up to the longest forecast less the retention period.
 */
export function matrix(builds: readonly Classified[], packDays: number) {
  const latest = (values: string[]) => values.reduce((a, b) => a > b ? a : b);
  const newestByModel = new Map<string, Classified>();
  for (const build of builds) if (build.buildId > (newestByModel.get(build.model)?.buildId ?? '')) newestByModel.set(build.model, build);
  const newest = [...newestByModel.values()];
  return CAPABILITIES.map(({ id, code, device, uses }) => {
    const using = builds.filter(uses);
    const until = !using.length ? null : newest.some(uses) ? 'newest' : latest(using.flatMap(build => device ? [build.expiresAt, build.packsUntil] : [build.expiresAt]));
    return { id, code, device, until, builds: using.length, models: [...new Set(using.map(build => build.model))].sort(),
      lastWriter: using.reduce<Classified | undefined>((a, b) => a && a.buildId > b.buildId ? a : b, undefined)?.writer ?? '', packDays };
  });
}

async function json(url: string, missing?: 'skip'): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (missing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function main(args: string[]) {
  if (args.includes('--help')) {
    console.log('Usage: pnpm release:matrix [--api <url>]\nLists the compatibility code that retained builds still need, and when each can go.\n--api defaults to AV_API_BASE.');
    return;
  }
  const at = args.indexOf('--api'), base = (at >= 0 ? args[at + 1] : process.env.AV_API_BASE)?.replace(/\/$/, '');
  if (!base) throw new Error('Set --api <url> or AV_API_BASE');
  const catalog = await json(`${base}/v1/catalog`) as { models: { model: string; available: boolean }[] };
  const builds: Classified[] = [];
  for (const { model: id } of catalog.models.filter(model => model.available)) {
    const runs = await json(`${base}/v1/models/${id}/runs`) as { retained: { buildId: string }[] };
    for (const { buildId } of runs.retained) {
      const manifest = await json(`${base}/v1/models/${id}/runs/${buildId}`, 'skip');
      if (manifest !== undefined) builds.push(classify(manifestV5Schema.parse(manifest))); // undefined: expired since listed
    }
  }
  const longest = Math.max(...catalog.models.map(({ model }) => getProduct(model)?.frameHours.at(-1) ?? 0));
  const rows = matrix(builds, Math.ceil((longest + 1) / 24 - RETENTION_DAYS));
  const idle = catalog.models.filter(model => !model.available).map(model => model.model);
  console.log(`${builds.length} retained builds on ${base}, ${new Date().toISOString()}${idle.length ? `; nothing published for ${idle.join(', ')}` : ''}\n`);
  console.log('| Capability | Retained builds using it | Models | Last writer | Code can go | Code |\n| --- | ---: | --- | --- | --- | --- |');
  for (const row of rows) {
    const until = row.until === 'newest' ? 'a newest build uses it' : row.until !== null ? `after ${row.until}`
      : row.device ? `${row.packDays} days after this first reads so` : 'now';
    console.log(`| ${row.id} | ${row.builds} | ${row.models.join(', ')} | ${row.lastWriter} | ${until} | ${row.code} |`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
