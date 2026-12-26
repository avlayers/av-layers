/** A dry and calm week, and the bars of the open pane: for tests of glides, routes and airspace sections. */
import { valueOf, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import type { SampleFeed } from '@av/sample';
import type { Hour } from '@av/sky';
import { blow } from '../../../packages/pilot/test/noon.ts';
import type { Bar } from '../src/core/bar.ts';
import { dayBars } from '../src/core/bars.ts';
import { S } from '../src/core/state.ts';
import { dayOf, hourIndex } from '../src/core/time.ts';
import { DRY, withHours } from './phone.ts';

export const LIFT = { top: 3600, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
export const STORM = { storm: 3, rain: 8 } as const;
export type Weather = Partial<Hour> & { readonly from?: number; readonly speed?: number };
/** A dry and calm hour, with the changes of a test. Elfer faces north-east. */
export function calm(hour: Hour, { from = 45, speed = 3, ...change }: Weather = {}): Hour {
  const wind = blow(from, speed);
  const levels = hour.levels.map(level => ({ ...level, ...wind, dew: (level.temp ?? 0) - 15 }));
  return { ...hour, ...DRY, ...wind, gust: kmh(12), lift: LIFT, levels, ...change };
}
/** The same hour all week. */
export const calmWeek = (feed: SampleFeed, change: Weather): Feed =>
  withHours(feed, hour => hour && calm(hour, change));

export const bars = (): readonly Bar[] => valueOf(dayBars('main', dayOf(S.t)))!;
export const barNow = (): Bar => bars()[hourIndex(S.t)]!;
export const isGreen = ({ verdict }: Bar): boolean => verdict === 'ok';
