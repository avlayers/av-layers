/** Airspace cross-section: the ground, the lift of the hour, every zone at its real heights, and a compass that turns the cut. */
import { limitsOver, pointName } from '@av/pilot';
import { shapes } from '@av/sky';
import { f, minBy, towards } from '@av/air/math';
import { asSlider, circle, drawingParts, path, placed, words, type Hits } from '@av/sky/svg';
import { format, S } from '@av/state';
import { liftStep } from '@av/tokens';
import { limitText, skySheet } from '@av/charts';
import { bandOver, middleOf } from '../paint/zones.ts';
import { liftAt, type Lift } from './call.ts';
import { HALF, zoneIn, type Crossed, type Cut } from './cut.ts';

interface Paper {
  readonly cut: Cut;
  /** The selected zone. */
  readonly open: Crossed | null;
  readonly lift: Lift;
  readonly w: number;
  readonly h: number;
  x(metres: number): number;
  y(z: number): number;
}
/** Least height of the picture, the greatest that zones give it, and the free height above the zones, the lift and the ground and below the ground, m. */
const MIN = 3600;
const MAX = 5000;
const OVER = 350;
const UNDER = 160;
const NO_LIFT: Lift = { top: null, climb: 0 };
function paperOf(cut: Cut, w: number, h: number): Paper {
  const ceilings = cut.zones.flatMap(({ zone, pieces }) =>
    pieces.flat().map(({ ground }) => Math.min(limitsOver(zone, ground)[1], MAX))
  );
  const lift = liftAt(S.t) ?? NO_LIFT;
  const grounds = cut.points.map(({ ground }) => ground);
  const hi = Math.max(MIN, lift.top ?? 0, ...ceilings, ...grounds) + OVER;
  const lo = Math.min(...grounds) - UNDER;
  return {
    cut,
    open: zoneIn(cut),
    lift,
    w,
    h,
    x: metres => ((metres + HALF) / (2 * HALF)) * w,
    y: z => h - ((z - lo) / (hi - lo)) * h
  };
}
function skyArt({ lift: { top, climb }, w, h, y }: Paper): string {
  const lift = top === null ? '' : path('lift-area', `M0 ${f(y(top))}H${w}V${h}H0Z`, { lift: liftStep(climb) });
  return skySheet('zone-sky', w, h) + lift;
}
/** Every zone. A tap selects it. */
const zonesArt = (paper: Paper, hits: Hits): string =>
  paper.cut.zones
    .map(crossed => {
      const { zone, pieces } = crossed;
      const d = pieces.map(piece => bandOver(zone, piece, paper).d).join('');
      hits.push({ d, act: `zone-pick:${zone.id}`, label: zone.name });
      return path('zone-cut', d, { zone: zone.kind, open: crossed === paper.open });
    })
    .join('');
/** The ground, and the place in the middle of the cut. */
function groundArt({ cut: { points, middle }, w, h, x, y }: Paper): string {
  const line = points.map(({ metres, ground }): shapes.Pt => [x(metres), y(ground)]);
  const at = y(middle.ground);
  return shapes.ground(line, w, h) + path('middle-line', `M${w / 2} 0V${f(at)}`) + shapes.launchDot(w / 2, at);
}

/** A narrower piece has its heights beside it, if there is room, px. */
const NARROW = 170;
const NUMBER = 56;
/** A floor has a number if it is higher than this above the ground, m. */
const FLOATS = 150;
/** A number on the picture: its text, and the side of `x` on which it is. */
interface Written {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly side: 1 | -1;
}
const SIZE = 'md';
const written = ({ text, x, y, side }: Written): string =>
  words('number', x, y, text, { size: SIZE, anchor: side > 0 ? undefined : 'end' });
/** Least distance of two numbers above each other, px. */
const APART = 18;
function isOver(a: Written, b: Written): boolean {
  const [left, right] = [a, b].map(({ text, x, side }) => {
    const other = x + side * shapes.widthOf(text, SIZE);
    return [Math.min(x, other), Math.max(x, other)] as const;
  }) as [readonly [number, number], readonly [number, number]];
  return Math.abs(a.y - b.y) < APART && left[0] < right[1] && right[0] < left[1];
}
/** Both limits of the open zone, in or beside its widest piece. */
function limitsOf(paper: Paper): readonly Written[] {
  const { open, w } = paper;
  if (!open) return [];
  const { zone, pieces } = open;
  const piece = minBy(pieces, one => one[0]!.metres - one.at(-1)!.metres)!;
  const { ground } = middleOf(piece);
  const [low, high] = limitsOver(zone, ground);
  const band = bandOver(zone, piece, paper);
  const right = band.left + band.wide;
  const isBeside = band.wide < NARROW && right < w - NUMBER;
  const place = isBeside
    ? ({ x: right + 7, side: 1 } as const)
    : ({ x: Math.min(w - 8, right - 9), side: -1 } as const);
  const top = {
    ...place,
    text: limitText(format(), zone.ceiling, high),
    y: Math.max(18, band.top + (isBeside ? 5 : 18))
  };
  if (low <= ground + FLOATS) return [top];
  return [top, { ...place, text: limitText(format(), zone.floor, low), y: band.low - 7 }];
}
/** Lift has a number if it is higher than this above the ground, m. */
const LOW_LIFT = 60;
/** The top of the lift, right of the middle, or left of it where a limit of the zone is. */
function topArt(paper: Paper, limits: readonly Written[]): string {
  const { cut, lift, w, y } = paper;
  const { top, climb } = lift;
  if (top === null || top <= cut.middle.ground + LOW_LIFT) return '';
  const at = y(top);
  const on = (side: 1 | -1): Written => ({ text: format().height(top), x: w / 2 + side * 20, y: at + 5, side });
  const number = limits.some(limit => isOver(limit, on(1))) ? on(-1) : on(1);
  return path('lift-end', `M${w / 2 - 15} ${f(at)}h30`, { lift: liftStep(climb) }) + written(number);
}
/** Length of the needle, px. */
const NEEDLE = 19;
/** The directions of both ends, and a compass that turns the cut. */
function compassArt({ w, h }: Paper, hits: Hits): string {
  const { azimuth } = S.zone!;
  const [there, back] = [pointName(azimuth), pointName(azimuth + 180)];
  const [east, north] = towards(azimuth, NEEDLE);
  const x = 33;
  const y = 34;
  const r = 26;
  const art =
    circle('compass', 0, 0, r) +
    path('compass-north', 'M0 -25l4.5 7h-9z') +
    path('cut-needle', `M${f(-east)} ${f(north)}L${f(east)} ${f(-north)}`) +
    circle('cut-needle-tip', east, -north, 5.5) +
    circle('cut-needle-hub', 0, 0, 2.6);
  const value = asSlider({
    label: 'Direction of the section',
    now: azimuth,
    range: [0, 360],
    text: `${back} to ${there}`
  });
  hits.push({ slide: 'azimuth', value, box: { x: x - r, y: y - r, width: 2 * r, height: 2 * r, round: r } });
  return (
    words('number', 8, h - 8, back, { size: 'sm', on: 'ground' }) +
    words('number', w - 8, h - 8, there, { size: 'sm', on: 'ground', anchor: 'end' }) +
    placed({ x, y }, art)
  );
}
export function cutPicture(cut: Cut, w: number, h: number) {
  const hits: Hits = [];
  const paper = paperOf(cut, w, h);
  const limits = limitsOf(paper);
  const parts = [
    skyArt(paper) + zonesArt(paper, hits) + groundArt(paper),
    ...limits.map(written),
    topArt(paper, limits) + compassArt(paper, hits)
  ];
  return { of: drawingParts('', { width: w, height: h, label: 'Airspace cross-section' }, parts.join('')), hits };
}
