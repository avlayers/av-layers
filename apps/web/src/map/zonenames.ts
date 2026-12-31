/** The class and the limit of every airspace in view, written inside of it where there is room. */
import { valueOf, type Airspace } from '@av/feed';
import { edges, textWidth, writeOn, type Rect, type Room, type Stage } from '@av/map';
import { boxOf, isRestrictive, isUnder, type Bound, type Pos } from '@av/pilot';
import { by } from '@av/air/math';
import type { MapStyle } from '@av/tokens';
import { viewFeed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { limitText } from '../paint/zones.ts';
import { isFlying } from './camera.ts';
import { airspaceInks } from './lines.ts';

/** `D 2900` for its floor, `D to 2900` from the ground up, `D FL 125` for a flight level. Limits above ground carry `AGL`. @internal */
export function wordsOf({ cls, floor, ceiling }: Pick<Airspace, 'cls' | 'floor' | 'ceiling'>): string {
  const text = (bound: Bound): string => limitText(bound, bound.metres) + (bound.overGround ? ' AGL' : '');
  const limit = floor.metres > 0 ? text(floor) : `to ${text(ceiling)}`;
  return cls ? `${cls} ${limit}` : limit;
}

/** Places for a name in shares of the visible part of an airspace, the middle first. */
const SHARES = [0.5, 0.35, 0.65, 0.2, 0.8, 0.08, 0.92];
const PLACES = SHARES.flatMap(x => SHARES.map(y => [x, y] as const)).sort(by(([x, y]) => Math.hypot(x - 0.5, y - 0.5)));
/** Around a text, and its height above and below the baseline, px. */
const TEXT = { beside: 4, above: 12, below: 5 };
/** The first place where the whole text is inside of the airspace and covers nothing. */
function placeIn(stage: Stage, zone: Airspace, half: number, room: Room): Pos | null {
  const [right, floor] = edges(stage.size);
  const [west, north, east, south] = boxOf(zone.rings.flat());
  const [x0, y0] = stage.at(west, north).map(v => Math.max(0, v)) as [number, number];
  const [x1, y1] = stage.at(east, south);
  const [w, h] = [Math.min(x1, right) - x0, Math.min(y1, floor) - y0];
  if (w < 2 * half || h < TEXT.above + TEXT.below) return null;
  const isInside = ([left, top, end, foot]: Rect): boolean =>
    [left, (left + end) / 2, end].every(x => [top, foot].every(y => isUnder(zone, stage.toWorld(x, y))));
  for (const [shareX, shareY] of PLACES) {
    const [x, y] = [x0 + shareX * w, y0 + shareY * h];
    const box: Rect = [x - half, y - TEXT.above, x + half, y + TEXT.below];
    if (box[0] >= 0 && box[2] <= right && box[1] >= 0 && box[3] <= floor && isInside(box) && room.claim(box))
      return stage.toWorld(x, y);
  }
  return null;
}

interface Name {
  readonly zone: Airspace;
  readonly words: string;
  readonly at: Pos;
}
/** Those of the map at rest. While it or the time moves they keep their places. */
let names: readonly Name[] = [];
function namesNow(stage: Stage, c: CanvasRenderingContext2D, font: string, room: Room): readonly Name[] {
  if (names.length && (stage.busy || isFlying() || S.scrub)) return names;
  const zones = (valueOf(viewFeed().airspace(viewBox())) ?? []).filter(isRestrictive);
  names = zones.toSorted(by(({ floor }) => floor.metres)).flatMap(zone => {
    const words = wordsOf(zone);
    const at = placeIn(stage, zone, textWidth(c, words, font) / 2 + TEXT.beside, room);
    return at ? [{ zone, words, at }] : [];
  });
  return names;
}
export function drawZoneNames(stage: Stage, c: CanvasRenderingContext2D, { number }: MapStyle, room: Room): void {
  const inks = airspaceInks();
  c.textAlign = 'center';
  for (const { zone, words, at } of namesNow(stage, c, number.font, room))
    writeOn(c, { ...number, color: inks[zone.kind].color }, words, ...stage.at(...at));
  c.textAlign = 'left';
}
