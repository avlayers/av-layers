/** The example days the old charts are tested with, 13 recorded and the rest made, as `Hour[]`. They move here when @av/windgram goes. */
import { readFileSync } from 'node:fs';
import { REAL_DAYS } from '../../windgram/src/fixtures/real.ts';
import { SCENARIOS } from '../../windgram/src/fixtures/scenarios.ts';
import { scenarioForecast } from '../../windgram/src/fixtures/sounding.ts';
import type { Hour } from '../src/index.ts';
import { readServed, type Served } from './served.ts';

export interface Example {
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  readonly hours: readonly Hour[];
}

/** The API also serves a storm level per hour; the made days predate it, so its published rule fills it in. */
function made(scenario: (typeof SCENARIOS)[number]): Served {
  const day = scenarioForecast(scenario);
  return {
    ...day,
    hours: day.hours.map(hour => ({
      ...hour,
      stormLevel: (hour.surface.precipitationMmHr ?? 0) >= 0.3 && (hour.surface.capeJkg ?? 0) >= 400 ? 2 : 0
    }))
  };
}
/** The served shape of one example, before it is read. */
export function raw(id: string): Served {
  const scenario = SCENARIOS.find(item => item.id === id);
  return scenario
    ? made(scenario)
    : (JSON.parse(
        readFileSync(new URL(`../../windgram/src/fixtures/real/${id}.json`, import.meta.url), 'utf8')
      ) as Served);
}
export const EXAMPLES: readonly Example[] = [...SCENARIOS, ...REAL_DAYS].map(({ id }) => {
  const day = raw(id);
  const middle = new Date(day.hours[Math.floor(day.hours.length / 2)]!.validAt);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: day.site.timeZone }).format(middle);
  return {
    id,
    lat: day.site.latitude,
    lon: day.site.longitude,
    hours: readServed(day, date).filter(hour => hour.hour >= 6 && hour.hour <= 20)
  };
});
