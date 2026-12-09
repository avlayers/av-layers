// Saves one local day of a live point forecast as a Windgram gallery example (packages/windgram/src/fixtures/real/).
// Usage: pnpm windgram:example <id> <model> <YYYY-MM-DD> --lat=<lat> --lon=<lon> [--api=https://...]
// The day must lie in the model's latest run; list the example in fixtures/real.ts.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ApiClient } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { createPointForecast } from '../packages/windgram/src/from-av-profile.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  lat: { type: 'string' }, lon: { type: 'string' }, api: { type: 'string', default: 'https://windy-av-api-production.jdorrance.workers.dev' },
} });
const [id, model, date] = positionals, { lat, lon } = values;
if (!id || !/^[a-z0-9-]+$/.test(id) || !model || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !lat || !lon || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
  throw new Error('Usage: pnpm windgram:example <id> <model> <YYYY-MM-DD> --lat=<lat> --lon=<lon> [--api=https://...]');
}
const api = new ApiClient({ baseUrl: values.api, requestTimeoutMs: 60_000 });
const build = await api.latest(model as ModelId);
const point = { lat: Number(lat), lon: Number(lon) };
const series = await api.pointSeries(build, point).load('forecast');
const forecast = createPointForecast(build, point)(build.manifest.frames, new Map(series.frames.map(frame => [frame.id, frame])), series.siteTerrain);
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: forecast.site.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const hours = forecast.hours.filter(hour => localDate.format(new Date(hour.validAt)) === date);
const localHour = new Intl.DateTimeFormat('en-GB', { timeZone: forecast.site.timeZone, hour: 'numeric', hourCycle: 'h23' });
// A gallery day shows the soaring day: at least six profiled hours between 08 and 17 local.
const daytime = hours.filter(hour => {
  const h = Number(localHour.format(new Date(hour.validAt)));
  return hour.levels.length > 0 && h >= 8 && h <= 17;
});
if (daytime.length < 6) throw new Error(`${model} has ${daytime.length} profiled daytime hours on ${date} at ${lat}, ${lon}`);
// Four significant digits keep every drawn value; the site keeps its requested coordinates.
const json = JSON.stringify({ ...forecast, hours }, (key, value: unknown) =>
  typeof value === 'number' && !Number.isInteger(value) && key !== 'latitude' && key !== 'longitude' ? Number(value.toPrecision(4)) : value);
const file = new URL(`../packages/windgram/src/fixtures/real/${id}.json`, import.meta.url);
await writeFile(file, `${json}\n`);
console.log(`${file.pathname}: ${hours.length} hours, ${json.length} B`);
