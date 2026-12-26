/** Weeks with known weather. */
import type { Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { blow, QUIET } from '../../../packages/pilot/test/noon.ts';
import { eachHour } from './app.ts';

/** What makes an hour dry and clear, with all of its checks made. */
const DRY = {
  ...{ rain: 0, storm: 0, risks: QUIET, rough: false },
  cover: { all: 0, low: 0, mid: 0, high: 0 }
} satisfies Partial<Hour>;
export const STORM = { storm: 3, rain: 8 } as const;
const LIFT = { top: 3600, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
/** The wind at every height: from a direction, and its speed, km/h. */
export interface Weather extends Partial<Hour> {
  readonly from?: number;
  readonly speed?: number;
}
/** A dry and calm hour with the changes of a test. Elfer faces north-east. */
export function calm(hour: Hour, { from = 45, speed = 3, ...change }: Weather = {}): Hour {
  const wind = blow(from, speed);
  const levels = hour.levels.map(level => ({ ...level, ...wind, dew: (level.temp ?? 0) - 15 }));
  return { ...hour, ...DRY, ...wind, gust: kmh(speed * 1.4), lift: LIFT, levels, ...change };
}
/** The same hour all week. */
export const calmWeek = (change?: Weather): Feed => eachHour(hour => calm(hour, change));
