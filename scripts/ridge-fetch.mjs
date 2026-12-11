// Ridge gate v5 fetch (plan c2-ridge-plan-v5.md §5/§7). Public reads only. Writes gzip files under $OUT, skipping any
// that already exist (resumable). Usage: node ridge-fetch.mjs <start YYYY-MM-DD> <end YYYY-MM-DD> <out dir>
import { mkdir, writeFile, access } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const [start, end, OUT] = process.argv.slice(2);
const UA = { 'user-agent': 'av-layers-validation' };
// Logical model -> Open-Meteo id candidates; the probe keeps the first that answers.
const IDS = { 'icon-eu': ['dwd_icon_eu', 'icon_eu'], gfs: ['ncep_gfs025', 'gfs025', 'ncep_gfs_global', 'gfs_global'], hrrr: ['ncep_hrrr_conus', 'gfs_hrrr'] };
const EU = ['icon-eu', 'gfs'], US = ['hrrr', 'gfs'];
const RIDGES = [
  ['icart', 49.4252, -2.5724, EU, true], ['pleinmont-w', 49.432, -2.6728, EU, true], ['jerbourg', 49.4214, -2.5344, EU, true],
  ['letacq', 49.2415, -2.2415, EU, true], ['plemont', 49.2548, -2.2328, EU, true], ['greve-de-lecq', 49.2496, -2.2071, EU, true],
  ['noirmont', 49.1691, -2.1665, EU, true], ['octeville', 49.5475, 0.0859, EU, true], ['le-roc-granville', 48.83528, -1.61133, EU, true],
  ['santa-pola', 38.22, -0.515, EU, true],
  ['torrey', 32.8902, -117.252, US, false], ['sand-city', 36.6252, -121.843, US, false], ['woodstock-va', 38.8706, -78.45, US, false]
];
const IEM = ['EGJB', 'EGJJ', 'LFOH', 'LFRF', 'LEAL', 'SAN', 'MRY'], COOPS = ['9410230', '9413450'];
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700];
const VARS = ['temperature_2m', 'dew_point_2m', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cloud_cover_low', 'precipitation', 'weather_code', 'is_day', 'boundary_layer_height',
  ...[80, 120, 180].flatMap(h => [`wind_speed_${h}m`, `wind_direction_${h}m`]),
  ...LEVELS.flatMap(p => [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`, `geopotential_height_${p}hPa`])];
const LEADS = { lead0: ['https://historical-forecast-api.open-meteo.com/v1/forecast', ''], day1: ['https://previous-runs-api.open-meteo.com/v1/forecast', '_previous_day1'] };
const PAUSE = 35_000;
let limited = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const exists = p => access(p).then(() => true, () => false);
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { headers: UA }).catch(e => ({ ok: false, status: 0, text: async () => String(e) }));
    if (r.ok) return r.text();
    const body = (await r.text()).slice(0, 300);
    if (r.status === 429) { limited = true; throw new Error(`429 rate limited: ${body}`); } // never hammer a limit
    if (r.status === 400 || i >= tries) throw new Error(`HTTP ${r.status} ${url.slice(0, 120)}: ${body}`);
    await sleep(15_000 * i);
  }
}
function quarters(a, b) {
  const out = [], last = Date.parse(b + 'T00:00:00Z');
  for (let t = Date.parse(a + 'T00:00:00Z'); t <= last; t += 92 * 864e5) out.push([new Date(t).toISOString().slice(0, 10), new Date(Math.min(last, t + 91 * 864e5)).toISOString().slice(0, 10)]);
  return out;
}
const save = async (p, text) => { await mkdir(join(p, '..'), { recursive: true }); await writeFile(p, gzipSync(text)); };

const report = [];
// Stations first (cheap).
for (const year of new Set([start.slice(0, 4), end.slice(0, 4)])) {
  for (const id of IEM) {
    const p = join(OUT, 'stations', `${id}_${year}.csv.gz`);
    if (await exists(p)) continue;
    const url = `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=${id}&data=all&year1=${year}&month1=1&day1=1&year2=${+year + 1}&month2=1&day2=1&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3`;
    try { const t = await get(url); const rows = t.split('\n').length - 2; report.push(`IEM ${id} ${year}: ${rows} rows`); if (rows < 1) throw new Error('0 rows'); await save(p, t); } catch (e) { report.push(`IEM ${id} ${year}: FAIL ${e.message}`); }
    await sleep(2000);
  }
  for (const id of COOPS) for (const [half, from, to] of [['a', '0101', '0630'], ['b', '0701', '1231']]) {
    const p = join(OUT, 'stations', `coops${id}_${year}${half}.csv.gz`);
    if (await exists(p)) continue;
    const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=wind&application=av-layers-validation&begin_date=${year}${from}&end_date=${year}${to}&station=${id}&time_zone=gmt&units=metric&interval=h&format=csv`;
    try { const t = await get(url); if (!t.startsWith('Date Time')) throw new Error(t.slice(0, 200)); report.push(`CO-OPS ${id} ${year}${half}: ${t.split('\n').length - 2} rows`); await save(p, t); } catch (e) { report.push(`CO-OPS ${id} ${year}${half}: FAIL ${e.message}`); }
    await sleep(2000);
  }
}
log(report.join('\n'));

// Probe each model x lead for one day; record which variables come back non-null.
const ok = {};
const idOf = {};
for (const [lead, [base, suffix]] of Object.entries(LEADS)) for (const model of new Set(RIDGES.flatMap(r => r[3]))) {
  const r = RIDGES.find(x => x[3].includes(model));
  for (const id of IDS[model]) for (const set of [VARS, VARS.filter(v => !v.includes('hPa')), VARS.filter(v => !v.includes('hPa') && v !== 'boundary_layer_height')]) {
    if (idOf[`${lead}:${model}`]) break;
    const q = new URLSearchParams({ latitude: r[1], longitude: r[2], start_date: start, end_date: start, hourly: set.map(v => v + suffix).join(','), models: id, wind_speed_unit: 'ms', timezone: 'GMT', elevation: 'nan', cell_selection: 'nearest' });
    try {
      const body = JSON.parse(await get(`${base}?${q}`, 2));
      const have = set.filter(v => (body.hourly?.[v + suffix] ?? []).filter(x => x !== null).length >= 0.95 * (body.hourly?.time?.length ?? 1));
      report.push(`probe ${lead} ${model}=${id}: ${have.length}/${VARS.length} vars; missing ${VARS.filter(v => !have.includes(v)).join(' ') || 'none'}; cell ${body.latitude},${body.longitude} elev ${body.elevation}`);
      if (have.includes('wind_speed_10m')) { ok[`${lead}:${model}`] = have; idOf[`${lead}:${model}`] = id; }
    } catch (e) { report.push(`probe ${lead} ${model}=${id}: FAIL ${e.message}`); }
    await sleep(3000);
  }
}
log(report.join('\n'));

// Day-1 only for gated ridges; lead0 for all. Ask only for the variables the probe found.
let n = 0;
for (const [from, to] of quarters(start, end)) for (const [name, lat, lon, models, gated] of RIDGES) for (const model of models) for (const [lead, [base, suffix]] of Object.entries(LEADS)) {
  if (limited || (lead === 'day1' && !gated)) continue;
  const have = ok[`${lead}:${model}`];
  if (!have?.length) continue;
  const p = join(OUT, lead, `${name}__${model}__${from}.json.gz`);
  if (await exists(p)) continue;
  const q = new URLSearchParams({ latitude: lat, longitude: lon, start_date: from, end_date: to, hourly: have.map(v => v + suffix).join(','), models: idOf[`${lead}:${model}`], wind_speed_unit: 'ms', timezone: 'GMT', elevation: 'nan', cell_selection: 'nearest' });
  try {
    const text = await get(`${base}?${q}`), body = JSON.parse(text), len = body.hourly?.time?.length ?? 0;
    const thin = have.filter(v => (body.hourly?.[v + suffix] ?? []).filter(x => x !== null).length < 0.95 * len);
    if (thin.length) report.push(`${lead} ${name} ${model} ${from}: under 95 % non-null: ${thin.join(' ')}`);
    await save(p, text); n++;
  } catch (e) { report.push(`${lead} ${name} ${model} ${from}: FAIL ${e.message}`); }
  await sleep(PAUSE);
}
report.push(`open-meteo files written: ${n}`);
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, `fetch-report-${start}.txt`), report.join('\n') + '\n');
log(report.join('\n'));
