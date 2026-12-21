/** Offline paired Stars replay. See packages/forecast/README.md. */
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getBit, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type CoverageMask } from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import { deriveFrame, starRatingModel, terrainReference, type NormalizedFrame, type TerrainReference } from '@av/forecast';
import {
  decodeStarReason, deriveNativeColumnDiagnostics, starLiftTopM, starReasonCode,
  STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_WIND_PROFILE_MISSING,
  STAR_RATING_PARAMETERS as P, type StarModel, type StarRatingInput
} from '@av/soaring';
import { buildIntervalDaylightTimestampsMs, createMaskDaylightTester } from '../packages/forecast/src/daylight.js';
import { columnReader, CREST_HEIGHT_M, starInput } from '../packages/forecast/src/native-fields.js';
import { starRatingPass } from '../packages/forecast/src/star-rating.js';
import { rateStarColumnWithLimits } from '../packages/soaring/src/star-rating.js';
import { loadCoverage } from '../apps/batch/src/coverage.js';
import { readLocalFile, sha256 } from '../apps/batch/src/local-file.js';
import { localForecastSource } from '../apps/batch/src/local-source.js';
import { createWrfZarrProvider } from '../apps/batch/src/wrf-zarr/provider.js';
import { getForecastProvider } from '../apps/batch/src/providers.js';
import { sourceModelId } from '../apps/batch/src/source.js';
import { PREPARED_DESCRIPTOR_MAX_BYTES, PREPARED_TERRAIN_CELL_BYTES } from '../apps/batch/src/terrain/sparse.js';
import { loadSparsePreparedTerrain } from '../apps/batch/src/terrain/staging.js';
import { acquisitionSupport, loadBundledFineCoverage, wholeDomainPlan } from '../apps/batch/src/whole-domain/coverage.js';

interface Trial {
  near?: boolean;
  crest?: boolean;
  noLift?: boolean;
  holes?: boolean;
  clear?: boolean;
  limits?: Parameters<typeof rateStarColumnWithLimits>[3];
}
const bounds = { near: true, crest: true, noLift: true, holes: true };
const limits = { gustKmh: 50, lowKmh: 55, clearKmh: 60 };
const trials = {
  v18: {}, near: { near: true }, crest: { crest: true }, noLift: { noLift: true },
  neighbours: { holes: true }, B: bounds, clearToTol: { clear: true },
  gust50: { limits: { gustKmh: limits.gustKmh } }, low55: { limits: { lowKmh: limits.lowKmh } },
  climb60: { limits: { clearKmh: limits.clearKmh } }, ridge60: { limits: { ridgeKmh: 60 } },
  noPair: { limits: { columnKmh: Infinity } }, C: { limits }, BC: { ...bounds, limits }
} satisfies Record<string, Trial>;
const incomplete = STAR_CHECK_HAZARD_INPUT_MISSING | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_BOUNDARY_INCOMPLETE;

export function trialWind(name: keyof typeof trials, model: StarModel, lit: boolean, read: (nearLimitM?: number) => StarRatingInput) {
  const change: Trial = trials[name], input = read(), tol = starLiftTopM(input);
  const ceiling = Math.min(input.ridgeM + P.ridgeClearanceM, Math.max(tol ?? input.ridgeM, input.ridgeM));
  const excludeCrest = change.crest && input.terrainM !== null && input.terrainM + CREST_HEIGHT_M > ceiling;
  const dropClear = tol === null ? change.noLift : change.clear;
  const candidate = {
    ...(change.near ? read(ceiling) : input),
    crestWindMps: excludeCrest && input.crestWindMps !== null ? 0 : input.crestWindMps,
    clearHazardWindMps: dropClear ? input.clearWindMps : input.clearHazardWindMps,
    clearWindReachM: change.holes ? undefined : input.clearWindReachM
  };
  const column = rateStarColumnWithLimits(candidate, model, lit, change.limits);
  return { column, candidate, tol, ceiling };
}

/** Each pass recomputes the whole neighbourhood. Keep only the control and one candidate in memory. */
export function studyWindFrame(frame: NormalizedFrame, mask: CoverageMask, model: StarModel, reference: TerrainReference) {
  const current = deriveFrame(frame, mask, { layers: ['star-rating', 'star-rating-reason'], starModel: model, terrainReference: reference });
  const stars = current['star-rating']!, codes = current['star-rating-reason']!;
  const end = Date.parse(frame.validAt);
  const daylight = createMaskDaylightTester(frame.grid, buildIntervalDaylightTimestampsMs(Date.parse(frame.intervals.fluxWindow.start), end));
  const sunUp = createMaskDaylightTester(frame.grid, [end]);
  const reader = columnReader(frame), native = reader.input;
  const fixed = new Uint8Array(frame.activeIndices.length);
  return (Object.keys(trials) as (keyof typeof trials)[]).map(trial => {
    const pass = starRatingPass(frame, model, reference);
    for (let i = 0; i < frame.activeIndices.length; i++) {
      const index = frame.activeIndices[i]!, count = reader.read(i);
      native.daylight = daylight(index);
      const lit = native.daylight && sunUp(index);
      const diagnostic = deriveNativeColumnDiagnostics(native, count), terrain = pass.terrain(i);
      const known = lit && Number.isFinite(codes.values[index]) && !(decodeStarReason(codes.values[index]!).checks & incomplete)
        && Number.isFinite(native.terrainM) && Number.isFinite(native.wind10mU) && Number.isFinite(native.wind10mV)
        && diagnostic.thermalVelocityMps !== null && diagnostic.thermalTopM !== null
        && diagnostic.blMeanWindU !== null && diagnostic.blMeanWindV !== null;
      fixed[i] = known ? 0 : 1;
      const { column } = trialWind(known ? trial : 'v18', model, lit,
        limit => starInput(frame, i, native, count, diagnostic, terrain, native.daylight!, limit));
      pass.record(i, column);
    }
    const blocked: Record<string, number> = {};
    const result = { trial, cells: 0, blocked, lost: 0, gained: 0, cautions: 0, noLift: 0, maxStars: 0, maxCell: -1 };
    pass.finish((i, after) => {
      const index = frame.activeIndices[i]!;
      if (!getBit(mask.output, index)) return;
      const before = stars.flags[index]!;
      const hard = after.status === 'hazard';
      if (trial === 'v18' && (before !== (hard ? STATUS_NO_LIFT : after.status === 'valid' ? STATUS_VALID : STATUS_UNAVAILABLE)
        || !Object.is(stars.values[index], Math.fround(after.stars ?? NaN)) || !Object.is(codes.values[index], starReasonCode(after) ?? NaN))) {
        throw new Error(`Stars control mismatch at ${index}`);
      }
      if (before === STATUS_UNAVAILABLE) return;
      result.cells++;
      // A changed neighbour cannot remove a directly untestable cell's warning.
      if (fixed[i] && before !== STATUS_NO_LIFT) return;
      if (hard || fixed[i]) {
        const factor = fixed[i] ? decodeStarReason(codes.values[index]!).factor! : after.factor!;
        blocked[factor] = (blocked[factor] ?? 0) + 1;
        if (before !== STATUS_NO_LIFT) result.gained++;
      } else if (before === STATUS_NO_LIFT) {
        if (after.stars === null) throw new Error(`Lost warning to unknown at ${index}`);
        result.lost++;
        // All removed hard stops keep a caution. C also caps any positive rating at ½★.
        const rating = 'limits' in trials[trial] ? Math.min(after.stars, P.minimumStars) : after.stars;
        if (rating === 0) result.noLift++;
        else result.cautions++;
        if (result.maxCell < 0 || rating > result.maxStars) { result.maxStars = rating; result.maxCell = index; }
      }
    });
    return result;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [model, cycle, hourText, source, file, parent] = process.argv.slice(2);
  const product = getProduct(model), hour = Number(hourText);
  if (!product || !cycle || !product.frameHours.includes(hour) || !source || !file) {
    throw new Error('Expected model cycle hour cache-or-source-store prepared-terrain-manifest');
  }
  const plan = wholeDomainPlan(product)!, mask = await loadCoverage(product);
  const fine = await loadBundledFineCoverage(product, plan), coverage = fine.mask.coverage;
  const activeIndices = acquisitionSupport(plan, coverage, mask).active;
  const descriptor = await readLocalFile(file, PREPARED_DESCRIPTOR_MAX_BYTES);
  const ref = { key: resolve(file).split(sep).slice(-4).join('/'), sha256: sha256(descriptor),
    bytes: descriptor.byteLength, arrayBytes: coverage.offsets.at(-1)! * PREPARED_TERRAIN_CELL_BYTES };
  const terrain = await loadSparsePreparedTerrain({ ref, out: resolve(file, '../../../..'), grid: plan.fine, coverage, coverageDescriptor: fine.bytes });
  const reference = terrainReference(plan, coverage, terrain.elevationM, terrain.valid, activeIndices);
  const forcingModel = parent ? getProduct(parent)?.modelId : product.forcingModel;
  if (parent && (!forcingModel || product.upstream.protocol !== 'wrf-zarr-v3')) throw new Error('Expected a configured WRF parent');
  // Old WRF receipts can use another forcing model and omit some current leads. Validate the chosen hour and parent.
  const provider = product.upstream.protocol === 'wrf-zarr-v3'
    ? createWrfZarrProvider({ ...product, forcingModel, frameHours: [hour] })
    : getForecastProvider(model, { numericWind: true });
  const session = await provider.open({ activeIndices, cycle, cacheDir: source, readOnlyCache: true,
    ...(provider.resolveRun ? { store: localForecastSource(source, sourceModelId(product)) } : { offline: true }) });
  try {
    const frame = await session.acquire(hour);
    const results = studyWindFrame(frame, mask, starRatingModel(product, hour), reference);
    console.log(JSON.stringify({ model, cycle, hour, forcingModel, results }, null, 2));
  } finally { await session.close(); }
}
