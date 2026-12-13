import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import type { Grid, ModelDefinition } from '@av/contracts';
import { parseFields, sampleFieldValuesAsync } from '@azohra/meteo.grib';
import { INDEXED_PRODUCT } from '../../../../tests/model-fixtures.js';
import { inspectIndexedGribField } from './admission.js';
import { indexedGribCurrentSpecs, indexedGribPressureSpecs } from './fields.js';
import { indexedSource } from './source.js';
import { sha256 } from '../local-file.js';
import type { IndexedGribFieldSpec } from './types.js';

// Real NOAA messages on the models.json grids from the 15 Aug 2026 00Z runs at f009: original sections 0–4, four original values repacked.
async function fixture(name: string) {
  const expected: { grid: Grid; fixtureSha256: string; metadataSha256: string; points: { index: number; value: number }[] } =
    JSON.parse(await readFile(new URL(`./fixtures/${name}.expect.json`, import.meta.url), 'utf8'));
  const bytes = gunzipSync(await readFile(new URL(`./fixtures/${name}.grib2.gz`, import.meta.url)));
  expect(sha256(bytes)).toBe(expected.fixtureSha256);
  return { expected, bytes };
}

const cycle = '2026-08-15T00:00:00Z';
/** The product's star build, with the MU aux selected. */
function starSource(modelId: string, auxSurface?: Record<string, unknown>) {
  const product = getProduct(modelId)!;
  expect(product.layers).toContain('star-rating');
  const upstream = product.upstream as { auxSurface: Record<string, unknown> };
  return indexedSource({ ...product, upstream: { ...upstream, auxSurface: auxSurface ?? upstream.auxSurface } } as ModelDefinition);
}
const aux = (source: ReturnType<typeof indexedSource>, id: string) => indexedGribCurrentSpecs(source, 9).find(spec => spec.auxId === id)!;
const options = (spec: IndexedGribFieldSpec, expectedStartHour = 9) => ({ cycle, spec, expectedStartHour, expectedEndHour: 9 });

async function admits(source: ReturnType<typeof indexedSource>, spec: IndexedGribFieldSpec, name: string, startHour = 9) {
  const { expected, bytes } = await fixture(name);
  const admitted = inspectIndexedGribField(source, bytes, options(spec, startHour));
  expect(admitted.receipt.metadataSha256).toBe(expected.metadataSha256);
  const sampled = await sampleFieldValuesAsync(admitted.field, Uint32Array.from(expected.points.map(point => point.index)));
  expected.points.forEach((point, i) => expect(sampled.values[i]).toBeCloseTo(point.value, 6));
  return { admitted, bytes };
}

describe('most-unstable CAPE (255-0 mb above ground)', () => {
  it('admits the GFS and RRFS layers under their models.json specs', async () => {
    const gfs = starSource('gfs'), gfsSpec = aux(gfs, 'capeMostUnstableJkg');
    expect(gfsSpec).toMatchObject({ variable: 'CAPE', level: '255-0 mb above ground', forecast: '9 hour fcst', statistic: 'instant', fixedSurface: [108, 25500, 108, 0] });
    expect((await admits(gfs, gfsSpec, 'gfs-cape-255-0mb-f009-sparse')).admitted.interval).toMatchObject({ kind: 'instant' });
    const rrfs = starSource('rrfs');
    await admits(rrfs, aux(rrfs, 'capeMostUnstableJkg'), 'rrfs-cape-255-0mb-f009-sparse');
  });

  it('refuses the layer under a single surface, another top or without its second surface', async () => {
    const source = starSource('gfs'), spec = aux(source, 'capeMostUnstableJkg'), { bytes } = await fixture('gfs-cape-255-0mb-f009-sparse');
    for (const fixedSurface of [[108, 25500], [108, 18000, 108, 0], [108, 25500, 108, 1000]] as const) {
      expect(() => inspectIndexedGribField(source, bytes, options({ ...spec, fixedSurface }))).toThrow(/fixed surface/);
    }
    const copy = Buffer.from(bytes);
    parseFields(copy)[0]!.section4[28] = 255;
    expect(() => inspectIndexedGribField(source, copy, options(spec))).toThrow(/fixed surface/);
  });

  it('still refuses an instant message without a layer when a layer is declared', async () => {
    const source = indexedSource(INDEXED_PRODUCT), bytes = await readFile(new URL('./fixtures/gfs-tmp-850mb.grib2', import.meta.url));
    const spec = indexedGribPressureSpecs(source, 6).find(candidate => candidate.key === '850.tmp')!;
    const at = (fixedSurface?: IndexedGribFieldSpec['fixedSurface']) => () =>
      inspectIndexedGribField(source, bytes, { cycle: '2026-08-11T18:00:00Z', spec: { ...spec, ...(fixedSurface ? { fixedSurface } : {}) }, expectedStartHour: 6, expectedEndHour: 6 });
    expect(at()).not.toThrow();
    expect(at([100, 85000, 108, 0])).toThrow(/fixed surface/);
  });
});

describe('hourly maxima (RRFS LTNG, PDT 4.8 process 2)', () => {
  const rrfs = getProduct('rrfs')!, upstream = rrfs.upstream as { auxSurface: Record<string, unknown> };
  // The gust slot carries LTNG until the lightning aux has its own id.
  const source = starSource('rrfs', { ...upstream.auxSurface,
    gust10mMps: { variable: 'LTNG', level: 'entire atmosphere', unit: 'm/s', surface: [10, 0], statistic: 2 } });
  const spec = aux(source, 'gust10mMps');

  it('labels the trailing interval maximum and admits it', async () => {
    expect(spec).toMatchObject({ forecast: '8-9 hour max fcst', statistic: 'maximum', role: 'current', fixedSurface: [10, 0] });
    const { admitted } = await admits(source, spec, 'rrfs-ltng-max-8-9h-sparse', 8);
    expect(admitted.interval).toMatchObject({ kind: 'window', process: 2, start: '2026-08-15T08:00:00.000Z', end: '2026-08-15T09:00:00.000Z' });
  });

  it('refuses it as an instant, as a mean and over a two-hour window', async () => {
    const { bytes } = await fixture('rrfs-ltng-max-8-9h-sparse');
    expect(() => inspectIndexedGribField(source, bytes, options({ ...spec, statistic: 'instant' }))).toThrow(/Expected instantaneous/);
    expect(() => inspectIndexedGribField(source, bytes, options({ ...spec, statistic: 'mean' }, 8))).toThrow(/statistical process/);
    expect(() => inspectIndexedGribField(source, bytes, options(spec, 7))).toThrow(/statistical window/);
  });
});
