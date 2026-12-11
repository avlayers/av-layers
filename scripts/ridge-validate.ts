// Ridge gate (plan c2-ridge-plan-v5): the GLO-30 descriptor at the test ridges, and the rule scored against station wind.
//   pnpm ridge:validate sites [--out dir]
//   pnpm ridge:validate score --data <fetch dir> --season 1|2 [--tune] [--frozen <sha>] [--out dir]
// Season 1 (2024-12-01 → 2025-11-30) tunes; season 2 (2025-12-01 → 2026-11-30) is the gate and needs `--frozen` = HEAD
// on a clean tree. Data comes from scripts/ridge-fetch.mjs (run by ridge-validate.yml).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { fromUrl } from 'geotiff';
import pRetry from 'p-retry';
import type { GeoPoint } from '@av/client';
import { RIDGE_TUNING, type RidgeTuning } from '../apps/preview/src/features/sites/ridge-lift';
import { ridgeFromHeights, ridgeSamplePoints, type RidgeTerrain } from '../apps/preview/src/features/sites/ridge-terrain';
import { SiteCatalog, tileKey, type Site } from '../apps/preview/src/features/sites/site-catalog';
import { SITE_TILES } from '../apps/preview/src/features/sites/site-tiles';
import { hourLabel, localHour, modelHours, parseCoops, parseIem, verdicts, wilson, type Baseline, type HourLabel, type OpenMeteo, type StationHour } from './ridge-score';
import { bilinear, tileId } from './site-terrain';

/** Gated ridges (plan §7) and the ridges only reported. `wind`/`wx` name station files; `elev` m turns METAR ceilings to MSL. */
interface Ridge { name: string; slug: string; lat: number; lon: number; wind: string; wx: string; zone: string; models: readonly string[]; gated: boolean }
const EU = ['icon-eu', 'gfs'], US = ['hrrr', 'gfs'];
const RIDGES: readonly Ridge[] = [
  { name: 'Icart', slug: 'icart', lat: 49.4252, lon: -2.5724, wind: 'EGJB', wx: 'EGJB', zone: 'Europe/Guernsey', models: EU, gated: true },
  { name: 'Pleinmont West', slug: 'pleinmont-w', lat: 49.432, lon: -2.6728, wind: 'EGJB', wx: 'EGJB', zone: 'Europe/Guernsey', models: EU, gated: true },
  { name: 'Jerbourg (Seaplane Bungalow)', slug: 'jerbourg', lat: 49.4214, lon: -2.5344, wind: 'EGJB', wx: 'EGJB', zone: 'Europe/Guernsey', models: EU, gated: true },
  { name: "Lobster Pot L'Etacq", slug: 'letacq', lat: 49.2415, lon: -2.2415, wind: 'EGJJ', wx: 'EGJJ', zone: 'Europe/Jersey', models: EU, gated: true },
  { name: 'Plemont', slug: 'plemont', lat: 49.2548, lon: -2.2328, wind: 'EGJJ', wx: 'EGJJ', zone: 'Europe/Jersey', models: EU, gated: true },
  { name: 'Greve de Lecq', slug: 'greve-de-lecq', lat: 49.2496, lon: -2.2071, wind: 'EGJJ', wx: 'EGJJ', zone: 'Europe/Jersey', models: EU, gated: true },
  { name: 'Noirmont', slug: 'noirmont', lat: 49.1691, lon: -2.1665, wind: 'EGJJ', wx: 'EGJJ', zone: 'Europe/Jersey', models: EU, gated: true },
  { name: 'Octeville', slug: 'octeville', lat: 49.5475, lon: 0.0859, wind: 'LFOH', wx: 'LFOH', zone: 'Europe/Paris', models: EU, gated: true },
  { name: 'Le Roc Granville', slug: 'le-roc-granville', lat: 48.83528, lon: -1.61133, wind: 'LFRF', wx: 'LFRF', zone: 'Europe/Paris', models: EU, gated: true },
  { name: 'Cabo de Santa Pola', slug: 'santa-pola', lat: 38.22, lon: -0.515, wind: 'LEAL', wx: 'LEAL', zone: 'Europe/Madrid', models: EU, gated: true },
  { name: 'Torrey Pines (San Diego)', slug: 'torrey', lat: 32.8902, lon: -117.252, wind: 'coops9410230', wx: 'SAN', zone: 'America/Los_Angeles', models: US, gated: false },
  { name: 'Sand City', slug: 'sand-city', lat: 36.6252, lon: -121.843, wind: 'coops9413450', wx: 'MRY', zone: 'America/Los_Angeles', models: US, gated: false },
  { name: 'Woodstock', slug: 'woodstock-va', lat: 38.8706, lon: -78.45, wind: '', wx: '', zone: 'America/New_York', models: US, gated: false }
];
const ELEV_M: Record<string, number> = { EGJB: 102, EGJJ: 84, LFOH: 95, LFRF: 14, LEAL: 43, SAN: 5, MRY: 78 };
const SEASONS = { 1: ['2024-12-01', '2025-11-30'], 2: ['2025-12-01', '2026-11-30'] } as const;
const WINDOW = [10, 16] as const;
/** Interval-maximum gust window (h) per model, as its live build describes the gust (ICON-EU; GFS and RRFS are valid-time). */
const GUST_WINDOW_H: Record<string, number> = { 'icon-eu': 1, gfs: 0, hrrr: 0 };
/** Stations dropped for under 60 % window coverage on season 1, frozen before season 2. */
const LOW_COVERAGE: readonly string[] = [];

const PUBLIC_SITES = fileURLToPath(new URL('../apps/preview/public', import.meta.url));

async function catalogSite({ name, lat, lon }: Ridge): Promise<Site> {
  const load = readFile(join(PUBLIC_SITES, 'sites', SITE_TILES.version, `${tileKey(lat, lon)}.json`), 'utf8').then(JSON.parse);
  const sites = await new Promise<Site[]>((resolve, reject) => { load.catch(reject); new SiteCatalog(() => load).want([tileKey(lat, lon)], resolve); });
  const site = sites.find(s => s.name === name);
  if (!site) throw new Error(`${name}: not in the catalogue`);
  return site;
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

const ridgeText = (r: RidgeTerrain | null) => r ? `${Math.round(r.zc)} m${r.coast ? ' coast' : ''}: ${r.faces.map(f => `${Math.round(f.alphaDeg)}° ${Math.round(f.thetaDeg)}° ${Math.round(f.reliefM)} m`).join(', ')}` : '–';

async function descriptors(): Promise<Map<string, { site: Site; terrain: RidgeTerrain | null }>> {
  const out = new Map<string, { site: Site; terrain: RidgeTerrain | null }>();
  for (const ridge of RIDGES) { const site = await catalogSite(ridge); out.set(ridge.slug, { site, terrain: ridgeFromHeights(await glo30(ridgeSamplePoints(site)), site) }); }
  return out;
}

const gz = async (path: string) => gunzipSync(await readFile(path)).toString('utf8');
const files = (dir: string, prefix: string) => existsSync(dir) ? readdirSync(dir).filter(f => f.startsWith(prefix)).map(f => join(dir, f)) : [];

/** All hours of `slug`/`model`/`lead` in `dir`, suffixes stripped. */
async function loadModel(dir: string, lead: string, slug: string, model: string) {
  const merged = new Map<number, ReturnType<typeof modelHours> extends Map<number, infer V> ? V : never>();
  let compression = false;
  for (const path of files(join(dir, lead), `${slug}__${model}__`)) {
    const raw = JSON.parse(await gz(path)) as OpenMeteo;
    const hourly = Object.fromEntries(Object.entries(raw.hourly).map(([k, v]) => [k.replace(/_previous_day\d$/, ''), v]));
    compression ||= 'boundary_layer_height' in hourly;
    for (const [t, h] of modelHours({ elevation: raw.elevation, hourly }, 'boundary_layer_height' in hourly, GUST_WINDOW_H[model]!)) merged.set(t, h);
  }
  return { hours: merged, compression };
}

async function loadStation(dir: string, ridge: Ridge): Promise<Map<number, StationHour>> {
  const read = async (id: string) => { const out = new Map<number, StationHour>(); for (const p of files(join(dir, 'stations'), `${id}_`)) for (const [t, o] of parseIem(await gz(p), ELEV_M[id] ?? 0)) out.set(t, o); return out; };
  const wx = await read(ridge.wx);
  if (!ridge.wind.startsWith('coops')) return wx;
  const out = new Map<number, StationHour>();
  for (const p of files(join(dir, 'stations'), `${ridge.wind}_`)) for (const [t, o] of parseCoops(await gz(p), wx)) out.set(t, o);
  return out;
}

/** One ridge-day in the window: labels, and per hour what each rule said (undefined where the model has no hour). */
interface Day { ridge: string; station: string; date: string; good: boolean; blown: boolean; strength: boolean; hours: { label: HourLabel | null; tier?: boolean; on?: boolean; b1?: boolean; reason: string | null }[]; caught: { tier: boolean; on: boolean; b1: boolean }; said: { tier: boolean; on: boolean; b1: boolean } }

/** A ridge's window days with their station labels and model hours, built once; `ridgeDays` scores them for a tuning. */
interface Prepared { ridge: Ridge; site: Site; terrain: RidgeTerrain; days: { date: string; t: number[]; m: Parameters<typeof verdicts>[2][]; labels: (ReturnType<typeof hourLabel> | null)[] }[] }
function prepare(ridge: Ridge, site: Site, terrain: RidgeTerrain, obs: Map<number, StationHour>, model: Map<number, Parameters<typeof verdicts>[2]>, season: readonly [string, string]): Prepared {
  const faces = terrain.faces.map(f => f.alphaDeg), byDate = new Map<string, number[]>();
  const from = Date.parse(`${season[0]}T00:00:00Z`) - 864e5, to = Date.parse(`${season[1]}T00:00:00Z`) + 2 * 864e5;
  for (let t = from; t < to; t += 3_600_000) {
    const { date, hour } = localHour(t, ridge.zone);
    if (date < season[0] || date > season[1] || hour < WINDOW[0] || hour > WINDOW[1]) continue;
    (byDate.get(date) ?? byDate.set(date, []).get(date)!).push(t);
  }
  const days: Prepared['days'] = [];
  for (const [date, t] of byDate) {
    const m = t.map(x => model.get(x));
    if (m.some(x => !x)) continue;
    days.push({ date, t, m: m as Parameters<typeof verdicts>[2][], labels: t.map(x => { const o = obs.get(x); return o ? hourLabel(o, faces, terrain.zc) : null; }) });
  }
  return { ridge, site, terrain, days };
}

function ridgeDays({ ridge, site, terrain, days: prepared }: Prepared, b1: Baseline, tuning: RidgeTuning): Day[] {
  return prepared.map(({ date, t, m, labels }) => {
    const v = m.map(x => verdicts(site, terrain, x, b1, tuning)), withData = labels.filter((l): l is ReturnType<typeof hourLabel> => l !== null);
    let run = 0, good = false;
    for (const l of labels) { run = l?.label === 'good' ? run + 1 : 0; good ||= run >= 2; }
    const blown = withData.length >= 5 && withData.every(l => l.blown !== null);
    // Strength days: blown out all window, mostly by on-face strength, no storm.
    const strength = blown && withData.every(l => l.blown !== 'storm') && withData.filter(l => l.blown === 'strength').length * 2 >= withData.length;
    const near = (key: Rule) => labels.some((l, i) => l?.label === 'good' && t.some((x, j) => Math.abs(x - t[i]!) <= 3_600_000 && v[j]![key]));
    return {
      ridge: ridge.slug, station: ridge.wind, date, good, blown, strength,
      hours: v.map((x, i) => ({ label: labels[i]?.label ?? null, tier: x.tier, on: x.on, b1: x.b1, reason: x.reason })),
      caught: { tier: near('tier'), on: near('on'), b1: near('b1') },
      said: { tier: v.some(x => x.tier), on: v.some(x => x.on), b1: v.some(x => x.b1) }
    };
  });
}

type Rule = 'tier' | 'on' | 'b1';
/** Station weights capping each station at a third of a pool (plan §7). */
function capWeights(counts: Map<string, number>): Map<string, number> {
  const w = new Map([...counts.keys()].map(k => [k, 1]));
  for (let i = 0; i < 20; i++) {
    const total = [...counts].reduce((s, [k, n]) => s + n * w.get(k)!, 0);
    for (const [k, n] of counts) { const others = total - n * w.get(k)!; if (n * w.get(k)! > total / 3 + 1e-9) w.set(k, others / 2 / n); }
  }
  return w;
}

/** Rates are station-capped; n counts distinct station-days (several ridges can share one station). */
interface Metrics { strengthFalse: number; blownFalse: number; catch: number; bad: number; goodShare: number; nStrength: number; nBlown: number; nGood: number; nHours: number; hourDays: number; stations: number }
function metrics(days: readonly Day[], rule: Rule): Metrics {
  const pool = (pick: (d: Day) => number) => { const c = new Map<string, number>(); for (const d of days) c.set(d.station, (c.get(d.station) ?? 0) + pick(d)); return capWeights(c); };
  const rate = (filter: (d: Day) => boolean, hit: (d: Day) => boolean) => {
    const sel = days.filter(filter), w = pool(d => +filter(d));
    const num = sel.reduce((s, d) => s + w.get(d.station)! * +hit(d), 0), den = sel.reduce((s, d) => s + w.get(d.station)!, 0);
    return { r: den ? num / den : Number.NaN, n: new Set(sel.map(d => `${d.station}|${d.date}`)).size };
  };
  const strength = rate(d => d.strength, d => d.said[rule]), blown = rate(d => d.blown, d => d.said[rule]), good = rate(d => d.good, d => d.caught[rule]);
  const hoursOf = (d: Day) => d.hours.filter(h => h[rule] && h.label !== null);
  const hw = pool(d => hoursOf(d).length);
  let bad = 0, goodH = 0, all = 0, n = 0;
  const hourDays = new Set<string>();
  for (const d of days) for (const h of hoursOf(d)) { const x = hw.get(d.station)!; all += x; n++; hourDays.add(`${d.station}|${d.date}`); if (h.label === 'good') goodH += x; else bad += x; }
  return { strengthFalse: strength.r, blownFalse: blown.r, catch: good.r, bad: all ? bad / all : Number.NaN, goodShare: all ? goodH / all : Number.NaN, nStrength: strength.n, nBlown: blown.n, nGood: good.n, nHours: n, hourDays: hourDays.size, stations: new Set(days.filter(d => d.good || d.blown).map(d => d.station)).size };
}

/** Station-day cluster bootstrap: 95 % intervals for the tier's metrics and the tier − B1 differences. */
function bootstrap(days: readonly Day[], rule: 'tier' | 'b1' = 'tier', rounds = 400) {
  const clusters = new Map<string, Day[]>();
  for (const d of days) { const k = `${d.station}|${d.date}`; (clusters.get(k) ?? clusters.set(k, []).get(k)!).push(d); }
  const keys = [...clusters.keys()], samples: { m: Metrics; dBad: number; dCatch: number }[] = [];
  let seed = 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let r = 0; r < rounds; r++) {
    const pick = keys.flatMap(() => clusters.get(keys[Math.floor(rand() * keys.length)]!)!);
    const t = metrics(pick, rule), b = metrics(pick, rule === 'tier' ? 'b1' : 'tier');
    samples.push({ m: t, dBad: t.bad - b.bad, dCatch: t.catch - b.catch });
  }
  const q = (xs: number[], p: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? Number.NaN; };
  const ci = (f: (s: (typeof samples)[number]) => number) => [q(samples.map(f), 0.025), q(samples.map(f), 0.975)] as const;
  return { strength: ci(s => s.m.strengthFalse), catch: ci(s => s.m.catch), bad: ci(s => s.m.bad), dBad: ci(s => s.dBad), dCatch: ci(s => s.dCatch) };
}

const pct = (x: number) => Number.isFinite(x) ? `${(100 * x).toFixed(1)} %` : '–';

/** Plan §4.2 + §7 bar for one model's season-2 days. */
function gate(days: readonly Day[], rule: 'tier' | 'b1' = 'tier') {
  const other = rule === 'tier' ? 'b1' : 'tier';
  const t = metrics(days, rule), on = metrics(days, 'on'), b = metrics(days, other), boot = bootstrap(days, rule);
  // Wilson on distinct station-days at the capped rate.
  const upper = Math.max(wilson(Math.round(t.strengthFalse * t.nStrength), t.nStrength)[1], boot.strength[1]), lower = Math.min(wilson(Math.round(t.catch * t.nGood), t.nGood)[0], boot.catch[0]);
  const strengthN = t.nStrength;
  const perRidge = [...new Set(days.map(d => d.ridge))].map(r => {
    const s = days.filter(d => d.ridge === r && d.strength), k = s.filter(d => d.said[rule]).length;
    return { r, n: s.length, k, lo: wilson(k, s.length)[0], good: days.filter(d => d.ridge === r && d.good).length, caught: days.filter(d => d.ridge === r && d.good && d.caught[rule]).length };
  });
  const checks: [string, boolean][] = [
    [`strength blown-out days called soarable ${pct(t.strengthFalse)} < 5 %, upper ${pct(upper)} < 10 % (n ${strengthN} ≥ 20)`, t.strengthFalse < 0.05 && upper < 0.1 && strengthN >= 20],
    [`all blown-out days ${pct(t.blownFalse)} ≤ FIT_ON ${pct(on.blownFalse)}`, !(t.blownFalse > on.blownFalse)],
    [`good days caught ${pct(t.catch)} ≥ 70 %, lower ${pct(lower)} ≥ 60 %`, t.catch >= 0.7 && lower >= 0.6],
    [`bad soarable hours ${pct(t.bad)}, upper ${pct(Math.max(boot.bad[1], wilson(Math.round(t.bad * t.nHours), t.nHours)[1]))} ≤ 10 %, good share ${pct(t.goodShare)} ≥ 50 %, ${t.nHours} h on ${t.hourDays} station-days (≥ 150, ≥ 40)`, Math.max(boot.bad[1], wilson(Math.round(t.bad * t.nHours), t.nHours)[1]) <= 0.1 && t.goodShare >= 0.5 && t.nHours >= 150 && t.hourDays >= 40],
    ...(rule === 'tier' ? [[`beats B1: bad ${pct(t.bad)} vs ${pct(b.bad)}, diff CI [${pct(boot.dBad[0])}, ${pct(boot.dBad[1])}] < 0; catch ${pct(t.catch)} vs ${pct(b.catch)} (≥ −5 pts)`, boot.dBad[1] < 0 && t.catch - b.catch >= -0.05] as [string, boolean]] : []),
    [`n: ${t.nBlown} blown-out ≥ 60, ${t.nGood} good ≥ 30, ${t.stations} stations ≥ 4`, t.nBlown >= 60 && t.nGood >= 30 && t.stations >= 4],
    [`no ridge with strength blown-out lower bound ≥ 10 %`, perRidge.every(p => p.lo < 0.1)]
  ];
  return { pass: checks.every(([, ok]) => ok), checks, perRidge, b1Wins: !(boot.dBad[1] < 0), t, b };
}

/** Season-1 grid: the rule's constants and B1's window, each the best worst-model catch whose strength-false and bad-hour rates hold for every model in `models`. */
function tune(perModel: Map<string, (b1: Baseline, tuning: RidgeTuning) => Day[]>, models: readonly string[]) {
  const runs = models.map(m => perModel.get(m)!).filter(Boolean);
  const best = <T>(grid: T[], score: (x: T) => Metrics[]) => {
    let top: { x: T; catch: number; bad: number } | null = null;
    for (const x of grid) {
      const ms = score(x);
      if (ms.some(m => !(m.strengthFalse < 0.05) || !(m.bad <= 0.1))) continue;
      const c = Math.min(...ms.map(m => m.catch)), bad = Math.max(...ms.map(m => m.bad));
      if (!top || c > top.catch + 1e-9 || Math.abs(c - top.catch) < 1e-9 && bad < top.bad) top = { x, catch: c, bad };
    }
    return top;
  };
  const rules: RidgeTuning[] = [];
  for (let minKmh = 8; minKmh <= 15; minKmh++) for (let maxKmh = 22; maxKmh <= 32; maxKmh += 2) for (const crestDeg of [40, 50]) for (const bandDeg of [60, 75, 90]) for (const lowCloudPct of [60, 80, 101]) rules.push({ minKmh, maxKmh, crestDeg, bandDeg, lowCloudPct });
  const windows: Baseline[] = [];
  for (let lo = 6; lo <= 18; lo += 2) for (let hi = lo + 4; hi <= 30; hi += 2) windows.push({ lo, hi });
  return {
    rule: best(rules, t => runs.map(days => metrics(days(B1, t), 'tier'))),
    b1: best(windows, w => runs.map(days => metrics(days(w, RIDGE_TUNING), 'b1')))
  };
}

/** B1's window, frozen with the rule's constants after season 1 tuning. */
const B1: Baseline = { lo: 12, hi: 18 };

async function score(dataDir: string, season: 1 | 2, out: string, doTune: boolean, frozen: string | undefined) {
  if (season === 2) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
    if (!frozen || head !== frozen || dirty) throw new Error('season 2 needs --frozen <HEAD sha> on a clean tree');
  }
  const span = SEASONS[season], dir = join(dataDir, (season === 1 ? '2024-11-30' : '2025-11-30'));
  if (!existsSync(join(dir, 'stations'))) throw new Error(`${dir}: no fetched data (scripts/ridge-fetch.mjs writes <out>/<first day>/)`);
  const ridges = await descriptors(), lines: string[] = [`# Ridge gate, season ${season} (${span[0]} → ${span[1]})`, ''];
  lines.push('| Ridge | Descriptor (GLO-30) | Gated |', '|---|---|---|', ...RIDGES.map(r => `| ${r.name} | ${ridgeText(ridges.get(r.slug)!.terrain)} | ${r.gated ? 'yes' : 'report'} |`), '');
  // Per model, the gate runs on one lead set: day 1 where it has every map height, else the shortest lead (plan §4.3, §7).
  type Part = Prepared;
  const perModel = new Map<string, { lead: string; days: (b1: Baseline, tuning: RidgeTuning) => Day[] }>(), reported: string[] = [];
  for (const model of ['icon-eu', 'gfs', 'hrrr']) {
    const sets = new Map<string, Part[]>();
    for (const lead of ['day1', 'lead0']) {
      const parts: Part[] = [];
      for (const ridge of RIDGES.filter(r => r.models.includes(model))) {
        const { site, terrain } = ridges.get(ridge.slug)!, { hours, compression } = await loadModel(dir, lead, ridge.slug, model);
        if (!terrain || !hours.size) continue;
        const obs = ridge.wind ? await loadStation(dir, ridge) : new Map<number, StationHour>();
        const windowHours = [...hours.keys()].filter(t => { const { date, hour } = localHour(t, ridge.zone); return date >= span[0] && date <= span[1] && hour >= WINDOW[0] && hour <= WINDOW[1]; });
        const coverage = windowHours.filter(t => obs.has(t)).length / Math.max(1, windowHours.length);
        const unread = windowHours.filter(t => hours.get(t)!.hour.aloft.some(w => !w)).length / Math.max(1, windowHours.length);
        reported.push(`- ${lead} ${model} ${ridge.name}: ${hours.size} model hours, map heights missing ${pct(unread)}, station coverage ${pct(coverage)}${compression ? ', compression on' : ''}`);
        const covered = season === 1 ? coverage >= 0.6 : !LOW_COVERAGE.includes(ridge.wind);
        if (ridge.gated && covered && unread < 0.05) parts.push(prepare(ridge, site, terrain, obs, hours, span));
        else if (!ridge.gated) {
          const days = ridgeDays(prepare(ridge, site, terrain, obs, hours, span), B1, RIDGE_TUNING), m = metrics(days, 'tier');
          reported.push(`  - report only: soarable on ${days.filter(d => d.said.tier).length}/${days.length} days; good station-days ${m.nGood} caught ${pct(m.catch)}; strength blown-out ${m.nStrength} called ${pct(m.strengthFalse)}`);
        }
      }
      if (parts.length) sets.set(lead, parts);
    }
    const lead = sets.has('day1') ? 'day1' : 'lead0', parts = sets.get(lead);
    if (parts) perModel.set(model, { lead, days: (b1, tuning) => parts.flatMap(p => ridgeDays(p, b1, tuning)) });
  }
  if (!perModel.size) throw new Error(`${dir}: no gated ridge has model and station data`);
  lines.push('## Data', '', ...reported, '');
  if (doTune) {
    const runs = new Map([...perModel].map(([m, { days }]) => [m, days]));
    for (const models of [['icon-eu'], ['gfs'], ['icon-eu', 'gfs']]) {
      const best = tune(runs, models);
      lines.push(`Tuning (season 1) for ${models.join(' + ')}: rule ${JSON.stringify(best.rule)}; B1 ${JSON.stringify(best.b1)}`, '');
    }
  }
  for (const [model, { lead, days }] of perModel) {
    const all = days(B1, RIDGE_TUNING), g = gate(all), reasons = new Map<string, number>();
    for (const d of all) for (const h of d.hours) if (h.label === 'good' && !h.tier || h.tier && h.label && h.label !== 'good') {
      const key = h.tier ? `soarable on a ${h.label} hour` : `good hour missed: ${h.reason ?? 'pass'}`;
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
    lines.push(`### ${model} (${lead}): ${g.pass ? '**PASS**' : '**FAIL**'}`, '', ...g.checks.map(([text, ok]) => `- ${ok ? '✓' : '✗'} ${text}`), '',
      '| Ridge | strength blown-out called / n | good caught / n |', '|---|---|---|', ...g.perRidge.map(p => `| ${p.r} | ${p.k}/${p.n} | ${p.caught}/${p.good} |`), '',
      `Why: ${[...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join('; ')}`, '');
    if (g.b1Wins) {
      const b = gate(all, 'b1');
      lines.push(`B1 is not beaten; B1 on its own: ${b.pass ? '**PASS**' : '**FAIL**'}`, '', ...b.checks.map(([text, ok]) => `- ${ok ? '✓' : '✗'} ${text}`), '');
    }
  }
  lines.push(`Constants: ${JSON.stringify(RIDGE_TUNING)}; B1 ${JSON.stringify(B1)}`);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, `ridge-gate-season${season}.md`), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}

async function sitesReport(): Promise<string> {
  const ridges = await descriptors();
  return ['# Ridge descriptors (GLO-30)', '', '| Ridge | Descriptor | Gated |', '|---|---|---|', ...RIDGES.map(r => `| ${r.name} | ${ridgeText(ridges.get(r.slug)!.terrain)} | ${r.gated ? 'yes' : 'report'} |`), ''].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' }, season: { type: 'string' }, tune: { type: 'boolean' }, frozen: { type: 'string' }, out: { type: 'string', default: 'output/ridge' } } });
  if (command === 'sites') {
    const report = await sitesReport();
    await mkdir(values.out, { recursive: true });
    await writeFile(join(values.out, 'ridge-sites.md'), report);
    console.log(report);
  } else if (command === 'score' && values.data && (values.season === '1' || values.season === '2')) {
    await score(values.data, Number(values.season) as 1 | 2, values.out, !!values.tune, values.frozen);
  } else {
    console.error('usage: pnpm ridge:validate sites [--out dir] | score --data <dir> --season 1|2 [--tune] [--frozen sha] [--out dir]');
    process.exitCode = 2;
  }
}
