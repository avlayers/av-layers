/** Replay the wind bits in the #1022 profile archive against fine terrain from the same builds. */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { buildIdSchema, canonicalGridJson, MAX_PROFILE_LEVELS, prepareGridGeometry, SAMPLE_BLOCK_SIZE as B, STATUS_MASK, STATUS_VALID, type WholeDomainGrid } from '@av/contracts';
import { frameChunkPath, framePath, runPath } from '@av/contracts/paths';
import { getProduct } from '@av/contracts/models';
import {
  assertWindFrameLayout, decodeTileMask, FINE_CELL, interleaveBytePlanesInPlace, parseWindFrame, planarChunks, WIND_FINE_CELL_BYTES, WIND_FRAME_LIMIT, windLayout
} from '@av/contracts/wind-data';
import { starRatingModel, terrainReference } from '@av/forecast';
import { decodeStarReason, deriveNativeColumnDiagnostics, STAR_CHECK_GUSTS, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, STAR_RATING_PARAMETERS as P } from '@av/soaring';
import { readLocalFile, sha256 } from '../apps/batch/src/local-file.js';
import { wholeDomainPlan } from '../apps/batch/src/whole-domain/coverage.js';
import { readBoundedBody } from '../packages/client/src/client-body.js';
import { starInput } from '../packages/forecast/src/native-fields.js';
import { trialWind } from './star-wind-study.js';

const wind = STAR_CHECK_WIND_LOW | STAR_CHECK_WIND_ALOFT | STAR_CHECK_GUSTS;
const profile = z.object({
  model: z.string(), buildId: buildIdSchema, id: z.string().regex(/^f\d{3}$/), cell: z.object({ index: z.int().nonnegative() }),
  lat: z.number(), lon: z.number(), modelTerrainM: z.number(),
  layers: z.object({
    'star-rating-reason': z.int(), 'thermal-top-msl': z.number(), 'thermal-velocity': z.number(), 'surface-lcl-msl': z.number().nullable(),
    'wind-10m-u': z.number(), 'wind-10m-v': z.number(), 'wind-gust-10m': z.number().nonnegative(), 'sfc-temp-c': z.number().nullable().optional()
  }),
  levels: z.array(z.object({
    heightM: z.number(), uWindMps: z.number().nullable(), vWindMps: z.number().nullable(), temperatureC: z.number().nullable().optional()
  })).min(1).max(MAX_PROFILE_LEVELS)
});
type Profile = z.infer<typeof profile>;

/** Keep one copy of each static terrain tile, pinned to the first sampled frame of this build. */
async function terrain(plan: WholeDomainGrid, rows: Profile[], cache: string, api?: string) {
  const { model, buildId, id } = rows[0]!, { native, fine, k } = plan;
  async function bytes(slot?: number, limit = WIND_FRAME_LIMIT) {
    const path = join(cache, `${model}-${buildId}-${id}-${slot ?? 'frame'}`);
    try { return await readLocalFile(path, limit); }
    catch (error) { if (!api || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const root = framePath(api + runPath({ model, buildId }), id), url = slot === undefined ? root : frameChunkPath(root, 'fine', slot);
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    const { bytes } = await readBoundedBody(response, limit);
    await writeFile(path, bytes, { flag: 'wx' });
    return bytes;
  }
  const frame = parseWindFrame(await bytes());
  if (frame.frame !== id) throw new Error('Frame mismatch');
  assertWindFrameLayout(frame, plan);
  const size = frame.fineTileSize, layout = windLayout(fine.width, fine.height, size);
  const mask = decodeTileMask(frame.fineMask, layout.count), columns = Math.ceil(fine.width / B);
  const geometry = prepareGridGeometry(native), indices = new Set(rows.map(r => r.cell.index)), blocks = new Set<number>();
  for (const index of indices) {
    const x = index % native.width, y = Math.floor(index / native.width);
    const point = geometry.gridToGeographic(x, y), metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (y >= native.height || !metrics || !(metrics.metersPerColumn > 0) || !(metrics.metersPerRow > 0)) throw new Error('Unknown native cell');
    const { metersPerColumn: dx, metersPerRow: dy } = metrics;
    const radius = Math.max(P.terrainReferenceRadiusM, P.terrainReferenceSpacings * Math.sqrt(dx * dy));
    const hx = Math.ceil(radius / (dx / k)), hy = Math.ceil(radius / (dy / k));
    if (hx > fine.width || hy > fine.height) throw new Error('Terrain disc exceeds grid');
    for (let by = Math.max(0, Math.floor((y * k - hy) / B)); by * B <= Math.min(fine.height - 1, y * k + hy); by++) {
      for (let bx = Math.floor((x * k - hx) / B); bx * B <= x * k + hx; bx++) {
        if (fine.wrapLongitude) blocks.add(by * columns + (bx + columns) % columns);
        else if (bx >= 0 && bx < columns) blocks.add(by * columns + bx);
      }
    }
  }
  // Index only the selected blocks. Validity comes from each fine companion cell.
  const blockIds = Uint32Array.from([...blocks].sort((a, b) => a - b)), cells = blockIds.length * B * B;
  const coverage = { ...fine, blockIds, offsets: Uint32Array.from({ length: blockIds.length + 1 }, (_, i) => i * B * B),
    output: new Uint8Array(cells / 8).fill(255), halo: new Uint8Array(cells / 8), gridHash: sha256(canonicalGridJson(fine)) };
  const elevation = new Float32Array(cells), valid = new Uint8Array(cells);
  const tiles = new Map<number, DataView>();
  for (const [j, block] of blockIds.entries()) {
    const x = block % columns * B, y = Math.floor(block / columns) * B;
    const logical = Math.floor(y / size) * Math.ceil(fine.width / size) + Math.floor(x / size);
    const slot = mask ? mask.slot(logical) : logical;
    if (slot < 0) continue;
    let tile = tiles.get(slot);
    if (!tile) {
      const raw = await bytes(slot, layout.chunkBytes);
      if (raw.length !== layout.chunkBytes) throw new Error('Truncated terrain tile');
      if (planarChunks(frame)) interleaveBytePlanesInPlace(raw, WIND_FINE_CELL_BYTES);
      tile = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      tiles.set(slot, tile);
    }
    for (let i = 0; i < B * B; i++) {
      const pos = (((y + Math.floor(i / B)) % size) * size + (x + i % B) % size) * WIND_FINE_CELL_BYTES;
      if ((tile.getUint8(pos + FINE_CELL.packed) & STATUS_MASK) !== STATUS_VALID) continue;
      valid[j * B * B + i] = 1;
      elevation[j * B * B + i] = tile.getInt16(pos + FINE_CELL.terrain, true);
    }
  }
  return terrainReference(plan, coverage, elevation, valid, indices);
}

const [archive, cache, api] = process.argv.slice(2);
if (!archive || !cache) throw new Error('Expected native-profiles.jsonl terrain-cache [API origin]');
const records = (await readLocalFile(archive, 1024 * 1024)).toString().trim().split('\n').map(line => profile.parse(JSON.parse(line)));
if (api) await mkdir(cache, { recursive: true });
const key = (r: Profile) => r.model + '/' + r.buildId;
for (const build of new Set(records.map(key))) {
  const rows = records.filter(r => key(r) === build);
  const product = getProduct(rows[0]!.model);
  if (!product) throw new Error('Unknown profile model');
  rows.sort((a, b) => a.id.localeCompare(b.id));
  const reference = await terrain(wholeDomainPlan(product)!, rows, cache, api);
  for (const { model, buildId, id, lat, lon, modelTerrainM: terrainM, cell, levels, layers } of rows) {
    const ridge = reference.ridgeM[cell.index]!, floor = reference.floorM[cell.index]!;
    const terrain = { ridgeM: Math.max(ridge, terrainM), reliefM: Math.max(0, ridge - floor) };
    const native = { terrainM, surfaceTemperatureC: layers['sfc-temp-c'] ?? NaN, wind10mU: layers['wind-10m-u'], wind10mV: layers['wind-10m-v'],
      levels: levels.map(l => ({ heightM: l.heightM, temperatureC: l.temperatureC ?? NaN, uMps: l.uWindMps, vMps: l.vWindMps })) };
    // Use the native thermal diagnostics in the archive. Wind checks precede the quality and storm gates.
    const diagnostic = { ...deriveNativeColumnDiagnostics(native), thermalTopM: layers['thermal-top-msl'],
      thermalVelocityMps: layers['thermal-velocity'], effectiveCloudLimitM: layers['surface-lcl-msl'] };
    const gust10mMps = { values: Float32Array.of(layers['wind-gust-10m']), missing: new Uint8Array(1) };
    const read = () => starInput({ auxSurface: { gust10mMps } }, 0, native, levels.length, diagnostic, terrain, true);
    const params = starRatingModel(product, Number(id.slice(1)));
    const { column, tol, ceiling } = trialWind('v19', params, true, read);
    const published = decodeStarReason(layers['star-rating-reason']).checks, expected = published & wind;
    const skip = !Number.isFinite(ridge - floor) || (published | column.checks) & STAR_CHECK_WIND_PROFILE_MISSING ? 'missing' : tol === null ? 'no-lift' : undefined;
    const trialEntries = skip ? undefined : (['v19', 'v18Limits', 'gust55'] as const).map(trial => [trial, trialWind(trial, params, true, read).column] as const);
    const checks = trialEntries && Object.fromEntries(trialEntries.map(([trial, col]) => [trial, col.checks & wind]));
    const hard = trialEntries && Object.fromEntries(trialEntries.map(([trial, col]) => [trial, col.windHazard >= 0]));
    console.log(JSON.stringify({ model, buildId, id, lat, lon, terrainM, ...terrain, tol, ceiling, expected, status: column.windHazard >= 0 ? 'hazard' : 'valid', skip, checks, hard }));
  }
}
