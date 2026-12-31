/** The example days as `Hour[]`: recorded ones and constructed ones. */
import { readFileSync } from 'node:fs';
import type { Hour } from '../src/index.ts';
import { scenarioForecast } from './scenario.ts';
import { SCENARIOS } from './scenarios.ts';
import { readServed, type Served } from './served.ts';

/** Recorded days: one local day of a point forecast each. Their files are in real/. */
export const REAL_DAYS = [
  { id: 'alice-springs', title: 'Alice Springs, AU · GFS' },
  { id: 'mystic', title: 'Mystic, Bright, AU · GFS' },
  { id: 'roldanillo', title: 'Roldanillo, CO · GFS' },
  { id: 'wanaka', title: 'Wanaka, NZ · ICON' },
  { id: 'rangitikei', title: 'Rangitikei, NZ · ICON' },
  { id: 'coronet', title: 'Coronet Peak, NZ · WRF 1.5 km' },
  { id: 'annecy', title: 'Annecy, FR · ICON-EU' },
  { id: 'point-mountain', title: 'Point of the Mountain, US · RRFS' }
] as const;

interface Example {
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  readonly hours: readonly Hour[];
}

/** The format of an example before conversion. */
export function raw(id: string): Served {
  const scenario = SCENARIOS.find(item => item.id === id);
  return scenario
    ? scenarioForecast(scenario)
    : (JSON.parse(readFileSync(`${import.meta.dirname}/real/${id}.json`, 'utf8')) as Served);
}
/** The local date of an example, `YYYY-MM-DD`. */
export function dateOf({ hours, site: { timeZone } }: Served): string {
  const middle = new Date(hours[Math.floor(hours.length / 2)]!.validAt);
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(middle);
}
export const EXAMPLES: readonly Example[] = [...SCENARIOS, ...REAL_DAYS].map(({ id }) => {
  const day = raw(id);
  return {
    id,
    lat: day.site.latitude,
    lon: day.site.longitude,
    hours: readServed(day, dateOf(day)).filter(hour => hour.hour >= 6 && hour.hour <= 20)
  };
});
