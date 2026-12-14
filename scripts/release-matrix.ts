import { pathToFileURL } from 'node:url';
import { getProduct } from '@av/contracts/models';
import { manifestV5Schema, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { EARLIER_COVERAGE_IDS, publishedVariant } from '../apps/api/src/published-variant.js';

/**
 * Compatibility code kept for published builds, and how to tell a build still needs it. The API side may go once no
 * retained build needs it; code that reads a build's data on the device (`device: true`) waits until offline packs
 * holding such a build have also run out, an hour after the build's last forecast hour.
 */
const CAPABILITIES: readonly { id: string; code: string; device: boolean; uses: (build: Classified) => boolean; variants?: (build: Classified) => readonly string[] }[] = [
  { id: 'legacy convergence descriptors', code: 'apps/api/src/published-variant.ts publishedVariant, contracts LegacyConvergence', device: false, uses: b => b.convergence !== undefined, variants: b => b.convergence ? [b.convergence] : [] },
  { id: 'legacy star descriptors', code: 'apps/api/src/published-variant.ts publishedVariant, contracts LegacyStar', device: false, uses: b => b.star !== undefined, variants: b => b.star ? [b.star] : [] },
  { id: 'earlier method ids', code: 'apps/api/src/published-variant.ts earlierMethodIds', device: false, uses: b => b.earlierMethods.length > 0, variants: b => b.earlierMethods },
  { id: 'earlier coverage ids', code: 'apps/api/src/published-variant.ts EARLIER_COVERAGE_IDS', device: false, uses: b => b.earlierCoverage },
  { id: 'lift palette rasters', code: 'lift raster route and readers (#310)', device: true, uses: b => b.liftRaster },
  { id: 'no storm level', code: 'storm fallbacks (CAPE with rain): @av/windgram meteogram, @av/client', device: true, uses: b => !b.stormLevel }
];

interface Classified {
  model: string;
  buildId: string;
  expiresAt: string;
  /** An hour after the last forecast hour: when an offline pack stops holding the build (`keptUntil`). */
  packsUntil: string;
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
  if (!variant) throw new Error(`${manifest.model} ${manifest.buildId}: descriptors match no variant the API reads`);
  const lastHour = Math.max(...manifest.frames.map(frame => Date.parse(frame.validTime)));
  return {
    model: manifest.model, buildId: manifest.buildId, expiresAt: manifest.expiresAt, packsUntil: new Date(lastHour + 3_600_000).toISOString(),
    ...variant.convergence && { convergence: variant.convergence }, ...variant.star && { star: variant.star }, earlierMethods: variant.earlierMethods,
    earlierCoverage: manifest.surfaces.some(surface => EARLIER_COVERAGE_IDS[product.coverageId]?.includes(surface.coverage.id)),
    liftRaster: manifest.artifacts.some(artifact => artifact.layer.startsWith('usable-lift-')),
    stormLevel: manifest.surfaces.some(surface => surface.layers.includes('storm-level'))
  };
}

/**
 * Per capability: the retained builds that use it and when its code can go: `null` now, `'newest'` while a model's
 * newest build still uses it, else the last such build's expiry (or, for device code, its offline packs' end).
 */
export function matrix(builds: readonly Classified[]) {
  const latest = (values: string[]) => values.reduce((a, b) => a > b ? a : b);
  const newestByModel = new Map<string, Classified>();
  for (const build of builds) if (build.buildId > (newestByModel.get(build.model)?.buildId ?? '')) newestByModel.set(build.model, build);
  const newest = [...newestByModel.values()];
  return CAPABILITIES.map(({ id, code, device, uses, variants }) => {
    const using = builds.filter(uses);
    const until = !using.length ? null : newest.some(uses) ? 'newest' : latest(using.map(build => device ? build.packsUntil : build.expiresAt));
    return { id, code, device, until, builds: using.length, models: [...new Set(using.map(build => build.model))].sort(),
      variants: [...new Set(using.flatMap(build => variants?.(build) ?? []))].sort() };
  });
}

async function json(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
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
  for (const { model: id } of catalog.models) {
    const runs = await json(`${base}/v1/models/${id}/runs`) as { retained: { buildId: string }[] };
    for (const { buildId } of runs.retained) builds.push(classify(manifestV5Schema.parse(await json(`${base}/v1/models/${id}/runs/${buildId}`))));
  }
  const rows = matrix(builds);
  console.log(`${builds.length} retained builds on ${base}, ${new Date().toISOString()}\n`);
  console.log('| Capability | Retained builds using it | Models | Variants | Code can go after | Code |\n| --- | ---: | --- | --- | --- | --- |');
  for (const row of rows) {
    const until = row.until === null ? 'now' : row.until === 'newest' ? 'a newest build uses it' : `${row.until}${row.device ? ' (offline packs)' : ''}`;
    console.log(`| ${row.id} | ${row.builds} | ${row.models.join(', ')} | ${row.variants.join(', ')} | ${until} | ${row.code} |`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
