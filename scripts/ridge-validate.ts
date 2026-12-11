// Ridge gate (plan c2-ridge-plan-v5): the GLO-30 descriptor at the test ridges, and the rule scored against station wind.
//   pnpm ridge:validate sites [--out dir]
//   pnpm ridge:validate score --data <fetch dir> --season 1|2 [--frozen <sha>] [--out dir]
// Season 1 (2024-12-01 → 2025-11-30) tuned the rule; season 2 (2025-12-01 → 2026-11-30) is the gate and needs `--frozen`
// = HEAD on a clean tree. Data comes from scripts/ridge-fetch.mjs (run by ridge-validate.yml).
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
import { ridgeFromHeights, ridgeSamplePoints, type RidgeTerrain } from '../apps/preview/src/features/sites/ridge-terrain';
import { SiteCatalog, tileKey, type Site } from '../apps/preview/src/features/sites/site-catalog';
import { SITE_TILES } from '../apps/preview/src/features/sites/site-tiles';
import { hourLabel, localHour, modelHours, parseCoops, parseIem, verdicts, wilson, type HourLabel, type ModelHour, type OpenMeteo, type StationHour } from './ridge-score';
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
const LOW_COVERAGE: readonly string[] = ['LFRF'];
/** Models the gate decides; the rest are reported (season 1: GFS kept over 10 % bad hours at every setting). */
const GATED_MODELS = ['icon-eu'];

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

/** All shortest-lead hours of `slug`/`model` in `dir`. */
async function loadModel(dir: string, slug: string, model: string): Promise<Map<number, ModelHour>> {
  const merged = new Map<number, ModelHour>();
  for (const path of files(join(dir, 'lead0'), `${slug}__${model}__`)) for (const [t, h] of modelHours(JSON.parse(await gz(path)) as OpenMeteo, GUST_WINDOW_H[model]!)) merged.set(t, h);
  return merged;
}

async function loadStation(dir: string, ridge: Ridge): Promise<Map<number, StationHour>> {
  const read = async (id: string) => { const out = new Map<number, StationHour>(); for (const p of files(join(dir, 'stations'), `${id}_`)) for (const [t, o] of parseIem(await gz(p), ELEV_M[id] ?? 0)) out.set(t, o); return out; };
  const wx = await read(ridge.wx);
  if (!ridge.wind.startsWith('coops')) return wx;
  const out = new Map<number, StationHour>();
  for (const p of files(join(dir, 'stations'), `${ridge.wind}_`)) for (const [t, o] of parseCoops(await gz(p), wx)) out.set(t, o);
  return out;
}

type Rule = 'tier' | 'on';
/** One ridge-day in the local window: station labels and what each rule said hour by hour. */
interface Day { ridge: string; station: string; date: string; good: boolean; blown: boolean; hours: { label: HourLabel | null; tier: boolean; on: boolean }[]; caught: Record<Rule, boolean>; said: Record<Rule, boolean> }

function ridgeDays(ridge: Ridge, site: Site, terrain: RidgeTerrain, obs: Map<number, StationHour>, model: Map<number, ModelHour>, season: readonly [string, string]): Day[] {
  const faces = terrain.faces.map(f => f.alphaDeg), byDate = new Map<string, number[]>();
  const from = Date.parse(`${season[0]}T00:00:00Z`) - 864e5, to = Date.parse(`${season[1]}T00:00:00Z`) + 2 * 864e5;
  for (let t = from; t < to; t += 3_600_000) {
    const { date, hour } = localHour(t, ridge.zone);
    if (date >= season[0] && date <= season[1] && hour >= WINDOW[0] && hour <= WINDOW[1]) (byDate.get(date) ?? byDate.set(date, []).get(date)!).push(t);
  }
  const days: Day[] = [];
  for (const [date, t] of byDate) {
    const m = t.map(x => model.get(x));
    if (m.some(x => !x)) continue;
    const v = m.map(x => verdicts(site, terrain, x!)), labels = t.map(x => { const o = obs.get(x); return o ? hourLabel(o, faces, terrain.zc) : null; });
    const withData = labels.filter(l => l !== null);
    let run = 0, good = false;
    for (const l of labels) { run = l?.label === 'good' ? run + 1 : 0; good ||= run >= 2; }
    const near = (key: Rule) => labels.some((l, i) => l?.label === 'good' && t.some((x, j) => Math.abs(x - t[i]!) <= 3_600_000 && v[j]![key]));
    days.push({
      ridge: ridge.slug, station: ridge.wind, date, good, blown: withData.length >= 5 && withData.every(l => l.blown !== null),
      hours: v.map((x, i) => ({ label: labels[i]?.label ?? null, ...x })),
      caught: { tier: near('tier'), on: near('on') }, said: { tier: v.some(x => x.tier), on: v.some(x => x.on) }
    });
  }
  return days;
}

/** Station weights capping each station at a third of a pool (plan §7); equal weights below three stations. */
function capWeights(counts: Map<string, number>): Map<string, number> {
  const w = new Map([...counts.keys()].map(k => [k, 1]));
  for (let i = 0; i < 20 && [...counts.values()].filter(Boolean).length >= 3; i++) {
    const total = [...counts].reduce((s, [k, n]) => s + n * w.get(k)!, 0);
    for (const [k, n] of counts) { const others = total - n * w.get(k)!; if (n * w.get(k)! > total / 3 + 1e-9) w.set(k, others / 2 / n); }
  }
  return w;
}

/** Station-capped rates; n counts distinct station-days (several ridges share a station). */
function metrics(days: readonly Day[], rule: Rule) {
  const pool = (pick: (d: Day) => number) => { const c = new Map<string, number>(); for (const d of days) c.set(d.station, (c.get(d.station) ?? 0) + pick(d)); return capWeights(c); };
  const rate = (filter: (d: Day) => boolean, hit: (d: Day) => boolean) => {
    const sel = days.filter(filter), w = pool(d => +filter(d));
    const den = sel.reduce((s, d) => s + w.get(d.station)!, 0);
    return { r: den ? sel.reduce((s, d) => s + w.get(d.station)! * +hit(d), 0) / den : Number.NaN, k: sel.filter(hit).length, n: new Set(sel.map(d => `${d.station}|${d.date}`)).size };
  };
  const hoursOf = (d: Day) => d.hours.filter(h => h[rule] && h.label !== null), hw = pool(d => hoursOf(d).length);
  let bad = 0, all = 0, n = 0;
  for (const d of days) for (const h of hoursOf(d)) { const x = hw.get(d.station)!; all += x; n++; if (h.label !== 'good') bad += x; }
  return { blown: rate(d => d.blown, d => d.said[rule]), good: rate(d => d.good, d => d.caught[rule]), bad: all ? bad / all : Number.NaN, nHours: n, stations: new Set(days.filter(d => d.good || d.blown).map(d => d.station)).size };
}

const pct = (x: number) => Number.isFinite(x) ? `${(100 * x).toFixed(1)} %` : '–';

/** The bar John picked on 2026-12-11 after season 1: no blown-out day marked, ≥ 60 % of good days caught, ≤ 10 % bad soarable hours. */
function gate(days: readonly Day[]) {
  const t = metrics(days, 'tier'), on = metrics(days, 'on');
  const [catchLo] = wilson(t.good.k, t.good.n), [, badHi] = wilson(Math.round(t.bad * t.nHours), t.nHours);
  const checks: [string, boolean][] = [
    [`blown-out days marked: ${t.blown.k} of ${t.blown.n} (0; FIT_ON ${pct(on.blown.r)})`, t.blown.k === 0],
    [`good days caught ${pct(t.good.r)} ≥ 60 % (Wilson lower ${pct(catchLo)}; FIT_ON ${pct(on.good.r)})`, t.good.r >= 0.6],
    [`bad soarable hours ${pct(t.bad)} ≤ 10 % (Wilson upper ${pct(badHi)}; FIT_ON ${pct(on.bad)}), ${t.nHours} h`, t.bad <= 0.1],
    [`n: ${t.blown.n} blown-out ≥ 60, ${t.good.n} good ≥ 30 station-days, ${t.stations} stations ≥ 4`, t.blown.n >= 60 && t.good.n >= 30 && t.stations >= 4]
  ];
  const perRidge = [...new Set(days.map(d => d.ridge))].map(r => {
    const of = days.filter(d => d.ridge === r);
    return `| ${r} | ${of.filter(d => d.blown && d.said.tier).length}/${of.filter(d => d.blown).length} | ${of.filter(d => d.good && d.caught.tier).length}/${of.filter(d => d.good).length} | ${pct(metrics(of, 'tier').bad)} |`;
  });
  return { pass: checks.every(([, ok]) => ok), checks, perRidge };
}

async function score(dataDir: string, season: 1 | 2, out: string, frozen: string | undefined) {
  if (season === 2) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
    if (!frozen || head !== frozen || dirty) throw new Error('season 2 needs --frozen <HEAD sha> on a clean tree');
  }
  const span = SEASONS[season], dir = join(dataDir, season === 1 ? '2024-11-30' : '2025-11-30');
  if (!existsSync(join(dir, 'stations'))) throw new Error(`${dir}: no fetched data (scripts/ridge-fetch.mjs writes <out>/<first day>/)`);
  const ridges = await descriptors(), lines = [`# Ridge gate, season ${season} (${span[0]} → ${span[1]})`, '', `Rule: ${frozen ?? 'working tree'}`, ''];
  lines.push('| Ridge | Descriptor (GLO-30) | Gated |', '|---|---|---|', ...RIDGES.map(r => `| ${r.name} | ${ridgeText(ridges.get(r.slug)!.terrain)} | ${r.gated ? 'yes' : 'report'} |`), '');
  for (const model of ['icon-eu', 'gfs', 'hrrr']) {
    const gated: Day[] = [], notes: string[] = [];
    for (const ridge of RIDGES.filter(r => r.models.includes(model))) {
      const { site, terrain } = ridges.get(ridge.slug)!, hours = await loadModel(dir, ridge.slug, model);
      if (!terrain || !hours.size) continue;
      const obs = ridge.wind ? await loadStation(dir, ridge) : new Map<number, StationHour>(), days = ridgeDays(ridge, site, terrain, obs, hours, span);
      const unread = [...hours.values()].filter(h => !h.aloft).length / hours.size;
      if (ridge.gated && !LOW_COVERAGE.includes(ridge.wind) && unread < 0.05) gated.push(...days);
      else notes.push(`- ${ridge.name}: soarable on ${days.filter(d => d.said.tier).length} of ${days.length} days${ridge.wind ? `; good days caught ${pct(metrics(days, 'tier').good.r)}` : ''}${ridge.gated ? ' (not gated: no station or no wind aloft)' : ''}`);
    }
    if (gated.length) {
      const g = gate(gated), decides = GATED_MODELS.includes(model);
      lines.push(`## ${model}: ${g.pass ? 'PASS' : 'FAIL'}${decides ? '' : ' (reported, not gated)'}`, '', ...g.checks.map(([text, ok]) => `- ${ok ? '✓' : '✗'} ${text}`), '',
        '| Ridge | blown-out days marked | good days caught | bad soarable hours |', '|---|---|---|---|', ...g.perRidge, '');
    } else lines.push(`## ${model}`, '');
    lines.push(...notes, '');
  }
  await mkdir(out, { recursive: true });
  await writeFile(join(out, `ridge-gate-season${season}.md`), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}

async function sitesReport(): Promise<string> {
  const ridges = await descriptors();
  return ['# Ridge descriptors (GLO-30)', '', '| Ridge | Descriptor | Gated |', '|---|---|---|', ...RIDGES.map(r => `| ${r.name} | ${ridgeText(ridges.get(r.slug)!.terrain)} | ${r.gated ? 'yes' : 'report'} |`), ''].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' }, season: { type: 'string' }, frozen: { type: 'string' }, out: { type: 'string', default: 'output/ridge' } } });
  if (command === 'sites') {
    const report = await sitesReport();
    await mkdir(values.out, { recursive: true });
    await writeFile(join(values.out, 'ridge-sites.md'), report);
    console.log(report);
  } else if (command === 'score' && values.data && (values.season === '1' || values.season === '2')) {
    await score(values.data, Number(values.season) as 1 | 2, values.out, values.frozen);
  } else {
    console.error('usage: pnpm ridge:validate sites [--out dir] | score --data <dir> --season 1|2 [--frozen sha] [--out dir]');
    process.exitCode = 2;
  }
}
