/** The visible part of the map, and the forecast of its launches from map data. */
import { known } from '@av/feed';
import type { Box, Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed } from './feed.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';

let box: Box | null = null;
let isMoving = false;
/** Called by the map after every movement, with its extent in world units. */
export function setView(view: Box, moves: boolean): void {
  box = view;
  isMoving = moves;
}
export const isMapMoving = (): boolean => isMoving;
/** Half of the assumed extent before the map is drawn, world units. */
const HALF = { x: 200, y: 300 };
export const viewBox = (): Box => {
  const { x, y } = S.map;
  return box ?? [x - HALF.x, y - HALF.y, x + HALF.x, y + HALF.y];
};

type LaunchHours = ReadonlyMap<string, Hour | null>;
let cached: { readonly key: string; readonly hours: LaunchHours | null | undefined } | null = null;
/* the feed is asked again in every draw, so it knows which data are visible */
beforeDraw(() => {
  cached = null;
});
/** The forecast of a launch in view from map data; null if there is none, undefined while loading. */
export function launchHour(spot: Spot, t: number): Hour | null | undefined {
  const view = viewBox();
  const ms = fullHour(t);
  const key = [...view, ms, S.model, dataVersion()].join('|');
  if (cached?.key !== key) cached = { key, hours: known(feed().launchHours(view, ms, chosen())) };
  return cached.hours && cached.hours.get(spot.id);
}
