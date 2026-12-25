/** Numbers on the mast and on the stems: heights that matter first, then wind, on the side the wind does not blow to. */
import type { Kit } from '@av/map/relief';
import { liftInk, shapes } from '@av/sky';
import { by } from '@av/sky/math';
import { Svg } from '@av/ui';
import { S } from '../../core/state.ts';
import { heightText, U } from '../../core/world.ts';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../things/index.ts';
import type { Sheet } from './sheet.tsx';

type Point = readonly [x: number, y: number];
type Side = 1 | -1;
/** Pixels for a letter of each kind. */
const LETTER = { cap: 4, wind: 9, height: 8.8 };
/** Half the height of a line of words, px. */
const LINE = 9;
/** Words over the mountains have a white edge by day and by night. */
const inkOf = (climb: number): string => liftInk(climb, false);

/** In front of the eye on launch. */
function gale(sheet: Sheet, { speed = 0, gust = null, verdict }: HeightMark, [x, y]: Point): void {
  const say = U().wind;
  sheet.room.take([x - 40, y, x + 40, y + 30]);
  const words = (
    <>
      {say(speed)}
      {gust !== null && <small>{say(gust)}</small>}
    </>
  );
  sheet.word('gale', [x, y + 6], 'gale', words, { verdict, isMiddle: true });
}
/** On top of the stem of a launch. */
function cap(sheet: Sheet, { id, z, climb = 0 }: HeightMark, [x, y]: Point): void {
  const words = U().height(z);
  const half = words.length * LETTER.cap;
  if (!sheet.room.claim([x - half, y - 20, x + half, y - 4])) return;
  sheet.word(`cap${id}`, [x, y - 21], 'cap', words, { color: inkOf(climb), isMiddle: true });
}
/** Left edge of words of a width, `gap` from the mast. */
const beside = (x: number, side: Side, gap: number, wide: number): number => (side > 0 ? x + gap : x - gap - wide);
function wind(sheet: Sheet, { z, speed = 0, verdict }: HeightMark, [x, y]: Point, side: Side): void {
  const words = U().wind(speed);
  const wide = 14 + words.length * LETTER.wind;
  const left = beside(x, side, 7, wide);
  if (!sheet.room.claim([left, y - LINE, left + wide, y + LINE])) return;
  sheet.word(`wind${Math.round(z)}`, [left, y - 10], 'wind', words, { verdict });
}
const SIGNS = {
  top: `<svg width="34" height="28" viewBox="-17 -20 34 28">${wing(1.5)}</svg>`,
  base: `<svg width="34" height="28" viewBox="0 -4 34 28">${shapes.cloud(17, 16, 30, 15, { seed: 3 })}</svg>`,
  freeze: `<svg width="34" height="28" viewBox="-17 -14 34 28"><circle r="9" fill="#fff" fill-opacity=".85"/>${shapes.flake(0, 0, 7)}</svg>`
};
/** The top of the lift, the base of the cloud, the height where it freezes. */
function sign(sheet: Sheet, mark: HeightMark, kind: keyof typeof SIGNS, [x, y]: Point, side: Side): void {
  const words = heightText(mark.z, S.site);
  const wide = words.length * LETTER.height + 4;
  const left = beside(x, side, 18, wide);
  if (!sheet.room.claim([left, y - LINE, left + wide, y + LINE])) return;
  sheet.room.take([x - 16, y - 13, x + 16, y + LINE]);
  sheet.word(`sign${kind}`, [x - 17, y - 14], 'sign', <Svg of={SIGNS[kind]} />);
  const style = kind === 'top' ? { color: inkOf(mark.climb ?? 0) } : {};
  sheet.word(kind, [left, y - 11], kind, words, style);
}

/** To which side of the mast most of the wind blows on the screen; numbers stand on the other one. */
function freeSide(marks: readonly HeightMark[], { screen }: Kit): Side {
  const blows = marks.reduce((sum, { at, tip }) => {
    const from = screen(at);
    const to = tip && screen(tip);
    return from && to ? sum + to[0] - from[0] : sum;
  }, 0);
  return blows < 0 ? 1 : -1;
}
const ORDER: Readonly<Record<HeightMark['kind'], number>> = { top: 0, base: 1, freeze: 2, wind: 3, gale: 3, cap: 4 };
export function heights(sheet: Sheet, marks: readonly HeightMark[]): void {
  const side = freeSide(marks, sheet.kit);
  for (const mark of [...marks].sort(by(({ kind }) => ORDER[kind]))) {
    const point = sheet.kit.screen(mark.at);
    if (!point) continue;
    const at: Point = [point[0], point[1]];
    const { kind } = mark;
    if (kind === 'gale') gale(sheet, mark, at);
    else if (kind === 'cap') cap(sheet, mark, at);
    else if (kind === 'wind') wind(sheet, mark, at, side);
    else sign(sheet, mark, kind, at, side);
  }
}
