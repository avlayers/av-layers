// Ridge rule validation (plan v2 §6) at a fixed test set of launches:
//   pnpm ridge:validate sites --out output/ridge                                   terrain descriptor from Terrarium z11 and GLO-30
//   pnpm ridge:validate hindcast --start 2025-12-01 --end 2026-11-30 --out output/ridge   rule on Open-Meteo historical forecasts
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { fromUrl } from 'geotiff';
import pRetry, { AbortError } from 'p-retry';
import { PNG } from 'pngjs';
import type { GeoPoint } from '@av/client';
import { DEM_TILES } from '../apps/preview/src/features/map/basemap';
import { groundPixels } from '../apps/preview/src/features/route/route-ground';
import { ridgeLift, type RidgeHour, type RidgeLevel, type RidgeVerdict } from '../apps/preview/src/features/sites/ridge-lift';
import { readRidge, ridgeFromHeights, ridgeSampleMask, ridgeSamplePoints, type RidgeTerrain } from '../apps/preview/src/features/sites/ridge-terrain';
import { SiteCatalog, tileKey, type Site } from '../apps/preview/src/features/sites/site-catalog';
import { SITE_TILES } from '../apps/preview/src/features/sites/site-tiles';
import { bilinear, tileId } from './site-terrain';

/** Launches with a known answer: soarable ridges in scope, mountains and flat fields out, a no-PG launch excluded by name. */
const TEST_SITES: readonly { name: string; lat: number; lon: number; expect: 'in' | 'out' | 'excluded'; region: 'us' | 'eu' | 'nz' | 'ca' }[] = [
  { name: 'Torrey Pines (San Diego)', lat: 32.8902, lon: -117.252, expect: 'in', region: 'us' },
  { name: 'Mussel Rock aka The Dumps', lat: 37.6708, lon: -122.494, expect: 'in', region: 'us' },
  { name: 'Point of the Mountain - North Side', lat: 40.4735, lon: -111.893, expect: 'in', region: 'us' },
  { name: 'Point ot the Mountain -South side (PotM)', lat: 40.457, lon: -111.902, expect: 'in', region: 'us' },
  { name: 'Dunstable', lat: 51.8734, lon: -0.5382, expect: 'in', region: 'eu' },
  { name: "Devil's Dyke", lat: 50.8857, lon: -0.21296, expect: 'in', region: 'eu' },
  { name: 'Ditchling Beacon', lat: 50.9033, lon: -0.1097, expect: 'in', region: 'eu' },
  { name: 'Dune de Pilat', lat: 44.5789, lon: -1.2206, expect: 'in', region: 'eu' },
  { name: 'Karioitahi A', lat: -37.276, lon: 174.653, expect: 'in', region: 'nz' },
  { name: 'Karioitahi E', lat: -37.2868, lon: 174.658, expect: 'in', region: 'nz' },
  { name: 'Mt. Si', lat: 47.5053, lon: -121.744, expect: 'out', region: 'us' },
  { name: 'Woodrat Mountain', lat: 42.2317, lon: -123.004, expect: 'out', region: 'us' },
  { name: 'Standard Tow Site', lat: 50.9286, lon: -113.005, expect: 'out', region: 'ca' },
  { name: 'WinchSpot', lat: 37.6574, lon: -7.54194, expect: 'out', region: 'eu' },
  { name: 'Fort Funston (no PG)', lat: 37.7139, lon: -122.503, expect: 'excluded', region: 'us' }
];
/** Open-Meteo model ids per region: GFS everywhere, plus the regional model closest to ours (HRRR stands in for RRFS). */
const MODELS: Record<string, readonly string[]> = { us: ['ncep_gfs_global', 'ncep_hrrr_conus'], eu: ['ncep_gfs_global', 'dwd_icon_eu'], nz: ['ncep_gfs_global'], ca: ['ncep_gfs_global'] };
const PRESSURES = [1000, 975, 950, 925, 900, 850, 800, 700] as const;
const HEIGHTS = [80, 120, 180] as const;
const HOURLY = [
  'temperature_2m', 'dew_point_2m', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cloud_cover_low', 'precipitation', 'weather_code', 'is_day',
  ...HEIGHTS.flatMap(h => [`wind_speed_${h}m`, `wind_direction_${h}m`, `temperature_${h}m`]),
  ...PRESSURES.flatMap(p => ['temperature', 'dew_point', 'wind_speed', 'wind_direction', 'geopotential_height'].map(v => `${v}_${p}hPa`))
];
const OPEN_METEO = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
const USER_AGENT = 'av-layers-validation';
/** One request per site, model and quarter, one at a time with a pause: about 35 weighted calls each on the free tier. */
const CHUNK_DAYS = 92, PAUSE_MS = 2000;
const WET_MM = 0.2, STORM_CODE = 95, LCL_M_PER_K = 125;

const PUBLIC_SITES = fileURLToPath(new URL('../apps/preview/public', import.meta.url));

/** The catalogue launch named `name` in the z6 tile at its coordinates. */
async function catalogSite({ name, lat, lon }: (typeof TEST_SITES)[number]): Promise<Site> {
  const load = readFile(join(PUBLIC_SITES, 'sites', SITE_TILES.version, `${tileKey(lat, lon)}.json`), 'utf8').then(JSON.parse);
  const sites = await new Promise<Site[]>((resolve, reject) => { load.catch(reject); new SiteCatalog(() => load).want([tileKey(lat, lon)], resolve); });
  const site = sites.find(s => s.name === name);
  if (!site) throw new Error(`${name}: not in the catalogue`);
  return site;
}

const terrariumTiles = new Map<string, Promise<Float32Array | null>>();
/** Terrarium heights (sea 0) at `points`, as the browser's `groundAlong` reads them. */
async function terrarium(points: GeoPoint[]): Promise<Float32Array> {
  const pixels = groundPixels(points), out = new Float32Array(points.length).fill(Number.NaN);
  for (const [i, { key, x, y }] of pixels.entries()) {
    let tile = terrariumTiles.get(key);
    if (!tile) {
      const [z, tx, ty] = key.split('/');
      terrariumTiles.set(key, tile = pRetry(async () => {
        const response = await fetch(DEM_TILES[0]!.replace('{z}', z!).replace('{x}', tx!).replace('{y}', ty!), { headers: { 'user-agent': USER_AGENT } });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`Terrarium ${key}: HTTP ${response.status}`);
        const { data } = PNG.sync.read(Buffer.from(await response.arrayBuffer())), heights = new Float32Array(256 * 256);
        for (let p = 0; p < heights.length; p++) heights[p] = Math.max(0, data[p * 4]! * 256 + data[p * 4 + 1]! + data[p * 4 + 2]! / 256 - 32768);
        return heights;
      }, { retries: 4 }));
    }
    const heights = await tile;
    if (heights) out[i] = heights[y * 256 + x]!;
  }
  return out;
}

/** GLO-30 heights (sea 0) at `points`, all in the 1° tile of the first; NaN outside it. */
async function glo30(points: GeoPoint[]): Promise<Float32Array> {
  const id = tileId(points[0]!.lat, points[0]!.lon), out = new Float32Array(points.length).fill(Number.NaN);
  const image = await pRetry(async () => (await fromUrl(`https://copernicus-dem-30m.s3.amazonaws.com/${id}/${id}.tif`)).getImage(), { retries: 4 });
  const [west, north] = image.getOrigin(), [dx, dy] = image.getResolution();
  const cols = points.map(p => (p.lon - west!) / dx!), rows = points.map(p => (p.lat - north!) / dy!);
  const x0 = Math.max(0, Math.floor(Math.min(...cols))), y0 = Math.max(0, Math.floor(Math.min(...rows)));
  const x1 = Math.min(image.getWidth(), Math.ceil(Math.max(...cols)) + 2), y1 = Math.min(image.getHeight(), Math.ceil(Math.max(...rows)) + 2);
  const [z] = await image.readRasters({ window: [x0, y0, x1, y1] }) as unknown as [ArrayLike<number>];
  const patch = { z, width: x1 - x0, height: y1 - y0, x: 0, y: 0, dxM: 30, dyM: 30, noData: image.getGDALNoData() };
  points.forEach((_, i) => {
    const x = cols[i]! - x0, y = rows[i]! - y0;
    if (x >= 0 && y >= 0 && x <= patch.width - 1 && y <= patch.height - 1) out[i] = Math.max(0, bilinear(patch, x, y));
  });
  return out;
}

const z11Keys = (points: GeoPoint[]) => groundPixels(points).map(pixel => pixel.key);
const ridgeText = (ridge: RidgeTerrain | null) => ridge ? `${Math.round(ridge.zc)} m${ridge.coast ? ' coast' : ''}: ${ridge.faces.map(f => `${Math.round(f.alphaDeg)}° ${Math.round(f.thetaDeg)}° ${Math.round(f.reliefM)} m`).join(', ')}` : '–';
/** Degrees from `deg` to the nearest good (2) sector of `wind`; Infinity without one. */
const goodGap = (deg: number, wind = 0) => Math.min(...Array.from({ length: 8 }, (_, s) => (wind >> 2 * s & 3) === 2 ? Math.max(0, Math.abs(((deg - s * 45) % 360 + 540) % 360 - 180) - 22.5) : Infinity));

/** Plan v2 §6.1: the descriptor at every test site from both DEMs, and the pass bar. */
async function sitesReport(): Promise<string> {
  const rows: string[] = [], tally = { inScope: 0, aligned: 0, compared: 0, close: 0, capped: 0, outOk: 0, out: 0 };
  for (const entry of TEST_SITES) {
    const site = await catalogSite(entry), points = ridgeSamplePoints(site), capped = !ridgeSampleMask(z11Keys(points), site);
    const ridge = await readRidge(site, z11Keys, terrarium);
    const raw = entry.expect === 'excluded' ? null : ridgeFromHeights(await terrarium(points));
    const fine = entry.expect === 'excluded' ? null : ridgeFromHeights(await glo30(points), site);
    const gap = raw ? Math.min(...raw.faces.map(f => goodGap(f.alphaDeg, site.wind))) : Infinity;
    const ratio = ridge && fine ? ridge.faces[0]!.reliefM / fine.faces[0]!.reliefM : null;
    if (entry.expect === 'in') {
      tally.inScope++; tally.capped += +capped;
      if (gap <= 0) tally.aligned++;
      if (ratio !== null) { tally.compared++; if (Math.abs(ratio - 1) <= 0.3) tally.close++; }
    } else { tally.out++; if (!ridge) tally.outOk++; }
    rows.push(`| ${site.name} | ${entry.expect} | ${ridgeText(ridge)}${capped ? ' (tile cap)' : ''} | ${ridgeText(raw)} | ${Number.isFinite(gap) ? `${Math.round(gap)}°` : '–'} | ${ridgeText(fine)} | ${ratio === null ? '–' : ratio.toFixed(2)} |`);
  }
  const check = (ok: boolean) => ok ? 'pass' : 'FAIL';
  return [
    '# Ridge descriptor check', '',
    '| Site | Expected | Terrarium z11 (sectors applied) | Terrarium, DEM face | DEM face past a good sector | GLO-30 (sectors applied) | H z11 / GLO-30 |', '|---|---|---|---|---|---|---|',
    ...rows, '',
    `- DEM face inside a good sector: ${tally.aligned}/${tally.inScope} in scope (≥ 90%): ${check(tally.aligned >= 0.9 * tally.inScope)}`,
    `- Terrarium relief within 30% of GLO-30: ${tally.close}/${tally.compared}: ${check(tally.close === tally.compared)}`,
    `- Expected-out and excluded sites null: ${tally.outOk}/${tally.out}: ${check(tally.outOk === tally.out)}`,
    `- Tile cap nulls in scope: ${tally.capped}/${tally.inScope} (≤ 10%): ${check(tally.capped <= 0.1 * tally.inScope)}`, ''
  ].join('\n');
}

/** Open-Meteo's hourly response for one model; arrays of `time` length. */
interface OpenMeteoHourly { readonly elevation: number; readonly hourly: Readonly<Record<string, readonly (number | string | null)[]>> }

/** Each hour of `response` as the rule reads it, or null where the surface state is missing. @internal */
export function ridgeHours(response: OpenMeteoHourly): { time: string; hour: RidgeHour | null }[] {
  const h = response.hourly, terrainM = response.elevation, value = (name: string, i: number) => { const v = h[name]?.[i]; return typeof v === 'number' ? v : null; };
  const wind = (mps: number | null, from: number | null) => mps === null || from === null ? { uMps: null, vMps: null } : { uMps: -mps * Math.sin(from * Math.PI / 180), vMps: -mps * Math.cos(from * Math.PI / 180) };
  return (h.time ?? []).map((time, i) => {
    const t2 = value('temperature_2m', i), td2 = value('dew_point_2m', i), w10 = value('wind_speed_10m', i), d10 = value('wind_direction_10m', i);
    if (w10 === null || d10 === null || !Number.isFinite(terrainM)) return { time: String(time), hour: null };
    const levels: RidgeLevel[] = [
      { heightM: terrainM + 2, pressureHpa: null, temperatureC: t2, dewPointC: td2, uMps: null, vMps: null },
      ...HEIGHTS.map(m => ({ heightM: terrainM + m, pressureHpa: null, temperatureC: value(`temperature_${m}m`, i), dewPointC: null, ...wind(value(`wind_speed_${m}m`, i), value(`wind_direction_${m}m`, i)) })),
      ...PRESSURES.map(p => ({ heightM: value(`geopotential_height_${p}hPa`, i) ?? Number.NaN, pressureHpa: p, temperatureC: value(`temperature_${p}hPa`, i), dewPointC: value(`dew_point_${p}hPa`, i), ...wind(value(`wind_speed_${p}hPa`, i), value(`wind_direction_${p}hPa`, i)) }))
    ].filter(l => l.heightM > terrainM && (l.temperatureC !== null || l.uMps !== null)).sort((a, b) => a.heightM - b.heightM).filter((l, j, all) => j === 0 || l.heightM > all[j - 1]!.heightM);
    const precipitation = value('precipitation', i) ?? 0, code = value('weather_code', i) ?? 0, gust = value('wind_gusts_10m', i);
    return {
      time: String(time),
      hour: {
        modelTerrainM: terrainM, wind10m: { mps: w10, fromDeg: d10 }, levels, gustKmh: gust === null ? null : gust * 3.6, stars: null,
        night: value('is_day', i) === 0, wet: precipitation >= WET_MM || code >= STORM_CODE, lowCloudPct: value('cloud_cover_low', i),
        cloudBaseM: t2 === null || td2 === null ? null : terrainM + 2 + LCL_M_PER_K * Math.max(0, t2 - td2)
      }
    };
  });
}

/** `[start, end]` (ISO dates, inclusive) cut into runs of at most `days` days. @internal */
export function dateChunks(start: string, end: string, days = CHUNK_DAYS): [string, string][] {
  const out: [string, string][] = [], last = Date.parse(`${end}T00:00:00Z`), day = 86_400_000;
  for (let from = Date.parse(`${start}T00:00:00Z`); from <= last; from += days * day) out.push([new Date(from).toISOString().slice(0, 10), new Date(Math.min(last, from + (days - 1) * day)).toISOString().slice(0, 10)]);
  return out;
}

async function openMeteo(site: GeoPoint, model: string, start: string, end: string, hourly: readonly string[] = HOURLY): Promise<OpenMeteoHourly> {
  const query = new URLSearchParams({ latitude: site.lat.toFixed(4), longitude: site.lon.toFixed(4), start_date: start, end_date: end, hourly: hourly.join(','), models: model, wind_speed_unit: 'ms', timezone: 'GMT', elevation: 'nan' });
  return pRetry(async () => {
    const response = await fetch(`${OPEN_METEO}?${query}`, { headers: { 'user-agent': USER_AGENT } });
    const body = await response.json() as OpenMeteoHourly & { reason?: string };
    // A refused request (bad variable or model, out of range) will not change on retry.
    if (response.status === 400) throw new AbortError(`${model} ${start}: ${body.reason ?? 'HTTP 400'}`);
    if (!response.ok) throw new Error(`${model} ${start}: HTTP ${response.status} ${body.reason ?? ''}`);
    return body;
  }, { retries: 4, minTimeout: 10_000 });
}

const REASONS = ['night', 'off', 'wet', 'cloud', 'dir', 'weak', 'strong', 'rough', 'gust'] as const;

/** Plan v2 §6.3 without observations: the rule's verdicts at every in-scope test ridge, per model, hour by hour. */
async function hindcast(start: string, end: string, out: string, only: readonly string[] | null): Promise<void> {
  const csv = ['site,model,time_utc,soarable,reason,on_slope_kmh,face_deg,compressed,wind10m_kmh,wind10m_from,gust_kmh,low_cloud_pct'];
  const summary: string[] = [], failures: string[] = [], started = Date.now();
  let requests = 0;
  // A one-day probe per model fails fast on a refused model or variable before the year is fetched.
  for (const model of new Set(Object.values(MODELS).flat().filter(m => !only || only.includes(m)))) {
    const region = Object.keys(MODELS).find(r => MODELS[r]!.includes(model))!, probe = TEST_SITES.find(s => s.region === region)!;
    await openMeteo(probe, model, start, start);
    requests++;
  }
  for (const entry of TEST_SITES.filter(s => s.expect === 'in')) {
    const site = await catalogSite(entry), ridge = await readRidge(site, z11Keys, terrarium);
    if (!ridge) { summary.push(`| ${site.name} | – | no descriptor | | | | |`); continue; }
    for (const model of MODELS[entry.region]!.filter(m => !only || only.includes(m))) {
      const counts = Object.fromEntries([...REASONS, 'none'].map(r => [r, 0])) as Record<string, number>, days = new Set<string>(), months = new Map<string, number>();
      let hours = 0, nodata = 0;
      for (const [from, to] of dateChunks(start, end)) {
        await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
        requests++;
        let response: OpenMeteoHourly;
        try { response = await openMeteo(site, model, from, to); } catch (error) { failures.push(`${site.name} ${model} ${from}: ${(error as Error).message}`); continue; }
        for (const { time, hour } of ridgeHours(response)) {
          const verdict: RidgeVerdict | null = hour && ridgeLift(ridge, site, hour);
          hours++;
          if (!hour || !verdict) { nodata++; continue; }
          counts[verdict.reason ?? 'none']!++;
          if (verdict.soarable) { days.add(time.slice(0, 10)); months.set(time.slice(0, 7), (months.get(time.slice(0, 7)) ?? 0) + 1); }
          const kmh = (mps: number) => (mps * 3.6).toFixed(1);
          csv.push([JSON.stringify(site.name), model, time, +verdict.soarable, verdict.reason ?? '', verdict.onSlopeKmh.toFixed(1), Math.round(verdict.faceDeg), +verdict.compressed, kmh(hour.wind10m.mps), Math.round(hour.wind10m.fromDeg), hour.gustKmh?.toFixed(1) ?? '', hour.lowCloudPct ?? ''].join(','));
        }
      }
      const day = hours - nodata - counts.night!;
      summary.push(`| ${site.name} | ${model} | ${ridgeText(ridge)} | ${counts.none} h, ${days.size} d | ${day} | ${nodata} | ${REASONS.filter(r => r !== 'night').map(r => `${r} ${counts[r]}`).join(', ')} | ${[...months].map(([m, n]) => `${m.slice(2)}: ${n}`).join(', ')} |`);
    }
  }
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'ridge-hindcast.csv'), `${csv.join('\n')}\n`);
  await writeFile(join(out, 'ridge-hindcast.md'), [
    `# Ridge hindcast ${start} to ${end}`, '',
    `Open-Meteo historical forecasts, ${requests} requests, ${Math.round((Date.now() - started) / 60_000)} min. Stars are unknown here, so the \`rough\` test does not run. No observations: verdicts only.`, '',
    '| Site | Model | Ridge | Soarable | Daylight hours read | No profile | First failing test (daylight) | Soarable hours by month |', '|---|---|---|---|---|---|---|---|',
    ...summary, '', ...(failures.length ? ['## Failed requests', '', ...failures.map(f => `- ${f}`), ''] : [])
  ].join('\n'));
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { start: { type: 'string' }, end: { type: 'string' }, out: { type: 'string', default: 'output/ridge' }, models: { type: 'string' } } });
  if (command === 'sites') {
    const report = await sitesReport();
    await mkdir(values.out, { recursive: true });
    await writeFile(join(values.out, 'ridge-sites.md'), report);
    console.log(report);
  } else if (command === 'hindcast' && values.start && values.end) {
    await hindcast(values.start, values.end, values.out, values.models ? values.models.split(',') : null);
  } else {
    console.error('usage: pnpm ridge:validate sites [--out dir] | hindcast --start YYYY-MM-DD --end YYYY-MM-DD [--models a,b] [--out dir]');
    process.exitCode = 2;
  }
}
