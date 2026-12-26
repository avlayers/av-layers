/** The numbers beside the mast and on the lift of the launches: heights first, then winds. */
import type { Rect } from '@av/map';
import type { FrameContext } from '@av/map/relief';
import { shapes } from '@av/sky';
import { by } from '@av/sky/math';
import { circle, drawing } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { Svg } from '@av/ui';
import { format, heightText } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../objects/index.ts';
import type { LabelSheet } from './sheet.tsx';

type Point = readonly [x: number, y: number];
type Side = 1 | -1;
/** Width of a letter of each kind, px. */
const LETTER = { cap: 4, wind: 9, height: 8.8 };
/** Half the height of a line, px. */
const LINE = 9;

/** The wind at launch, in the view from there. */
function launchWind(sheet: LabelSheet, { speed = 0, gust = null, verdict }: HeightMark, [x, y]: Point): void {
  const { wind: text } = format();
  sheet.room.take([x - 40, y, x + 40, y + 30]);
  const content = (
    <>
      {text(speed)}
      {gust !== null && <small>{text(gust)}</small>}
    </>
  );
  sheet.label('launch', [x, y + 6], 'launch', content, { verdict, isMiddle: true });
}
/** The top of the lift over a launch. */
function cap(sheet: LabelSheet, { id, z, climb = 0 }: HeightMark, [x, y]: Point): void {
  const text = format().height(z);
  const half = text.length * LETTER.cap;
  if (!sheet.room.claim([x - half, y - 20, x + half, y - 4])) return;
  sheet.label(`cap${id}`, [x, y - 21], 'cap', text, { lift: liftStep(climb), isMiddle: true });
}
/** Takes the space of a label `gap` px beside the mast, on the first side that is free. Returns its left edge, or null. */
function claimBeside(
  { room }: LabelSheet,
  [x, y]: Point,
  sides: readonly Side[],
  { gap, wide }: { readonly gap: number; readonly wide: number }
): number | null {
  const lefts = sides.map(side => (side > 0 ? x + gap : x - gap - wide));
  return lefts.find(left => room.claim([left, y - LINE, left + wide, y + LINE])) ?? null;
}
/** On the side without the arrows, or else ahead of its own arrow. */
function wind(sheet: LabelSheet, { z, speed = 0, verdict, head }: HeightMark, at: Point, side: Side): void {
  const text = format().wind(speed);
  const put = ([x, y]: Point, on: Side): boolean => {
    const left = claimBeside(sheet, [x, y], [on], { gap: 7, wide: 14 + text.length * LETTER.wind });
    if (left !== null) sheet.label(`wind${Math.round(z)}`, [left, y - 10], 'wind', text, { verdict });
    return left !== null;
  };
  if (put(at, side)) return;
  const ahead = head && sheet.context.toScreen(head);
  if (ahead) put([ahead[0], ahead[1]], ahead[0] < at[0] ? -1 : 1);
}
/** Width of a sign, px. */
const SIGN = 34;
const signSvg = (x: number, y: number, art: string): string =>
  drawing('', { width: SIGN, height: 28, view: [x, y, SIGN, 28] }, art);
const SIGNS = {
  top: signSvg(-17, -20, wing(1.5)),
  base: signSvg(0, -4, shapes.cloud(17, 16, 30, 15, { seed: 3 })),
  freeze: signSvg(-17, -14, circle('flake-ground', 0, 0, 9) + shapes.flake(0, 0, 7))
};
/** The top of the lift, cloud base, or the freezing level. */
function sign(sheet: LabelSheet, mark: HeightMark, kind: keyof typeof SIGNS, at: Point, side: Side): void {
  const text = heightText(mark.z, S.site);
  const [x, y] = at;
  /* two of them can be at the same height: the second one has its sign beside its number */
  const onMast: Rect = [x - 16, y - 13, x + 16, y + LINE];
  const isOnMast = sheet.room.free(onMast);
  const wide = text.length * LETTER.height + 4 + (isOnMast ? 0 : SIGN);
  const edge = claimBeside(sheet, at, [side, side > 0 ? -1 : 1], { gap: 18, wide });
  if (edge === null) return;
  if (isOnMast) sheet.room.take(onMast);
  const left = isOnMast ? edge : edge + SIGN;
  sheet.label(`sign${kind}`, [isOnMast ? x - 17 : edge, y - 14], 'sign', <Svg of={SIGNS[kind]} />);
  sheet.label(kind, [left, y - 11], kind, text, kind === 'top' ? { lift: liftStep(mark.climb ?? 0) } : {});
}

/** The side of the mast for the numbers: the one to which less wind blows. */
function freeSide(marks: readonly HeightMark[], { toScreen }: FrameContext): Side {
  const blows = marks.reduce((sum, { at, head }) => {
    const from = toScreen(at);
    const to = head && toScreen(head);
    return from && to ? sum + to[0] - from[0] : sum;
  }, 0);
  return blows < 0 ? 1 : -1;
}
const ORDER: Readonly<Record<HeightMark['kind'], number>> = { top: 0, base: 1, freeze: 2, wind: 3, launch: 3, cap: 4 };
/** The most important first, and the strongest wind, because there is not always room for all. */
const byWeight = by<HeightMark>(
  ({ kind }) => ORDER[kind],
  ({ speed = 0 }) => -speed
);
export function heights(sheet: LabelSheet, marks: readonly HeightMark[]): void {
  const side = freeSide(marks, sheet.context);
  for (const mark of marks.toSorted(byWeight)) {
    const point = sheet.context.toScreen(mark.at);
    if (!point) continue;
    const at: Point = [point[0], point[1]];
    const { kind } = mark;
    if (kind === 'launch') launchWind(sheet, mark, at);
    else if (kind === 'cap') cap(sheet, mark, at);
    else if (kind === 'wind') wind(sheet, mark, at, side);
    else sign(sheet, mark, kind, at, side);
  }
}
