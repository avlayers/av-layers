/** Airspace in the sky of a day, and in the sounding. Its chip is inside the zone, at the edge one would reach, and opens the cut through it. */
import type { Airspace } from '@av/feed';
import type { Heights } from '@av/pilot';
import { shapes } from '@av/sky';
import { rect, words } from '@av/sky/svg';
import type { Paper } from './paper.ts';
import { GUTTER } from './sheet.ts';
import { limitsAround, zoneChip, zoneWords } from './zones.ts';

/** A zone has to reach at least this far above the lower edge and below the upper one, m. */
const MIN = { over: 80, under: 60 };
/** An area of a picture, px. */
export type Area = readonly [left: number, top: number, right: number, bottom: number];
const isOver = (one: Area, other: Area): boolean =>
  one[0] < other[2] && one[2] > other[0] && one[1] < other[3] && one[3] > other[1];
/** Size of a chip, its text in it, and its distance from its end, px. */
const CHIP = { high: 21, base: 15.5, beside: 5, around: 14 };
/** An airspace in a picture, px. */
interface Roof {
  readonly zone: Airspace;
  readonly limits: Heights;
  readonly isOnGround: boolean;
  readonly top: number;
  readonly foot: number;
  readonly text: string;
  readonly chip: Area;
}
/** The airspace over a place. A chip ends at the first of `ends` where it covers none of the `texts` and no other chip. */
export function roofsOver(paper: Paper, ends: readonly number[], texts: readonly Area[] = []): readonly Roof[] {
  const { view, spot, scale, y } = paper;
  const { lo, hi } = scale;
  const taken = [...texts];
  return view.zones.flatMap((zone): readonly Roof[] => {
    const limits = limitsAround(zone, spot);
    const [low, high] = limits;
    if (low >= hi - MIN.under || high <= lo + MIN.over) return [];
    /* from above for a zone on the ground, from below for every other one */
    const isOnGround = low <= lo + MIN.over;
    const top = Math.max(0, y(Math.min(high, hi)));
    const foot = y(isOnGround ? lo : low);
    const text = zoneWords(view.format, zone, limits, isOnGround, view.from !== null);
    const wide = shapes.widthOf(text, 'sm') + CHIP.around;
    const up = isOnGround ? Math.min(top + 5, foot - 26) : foot - 25;
    const areas = ends.map((end): Area => [end - CHIP.beside - wide, up, end - CHIP.beside, up + CHIP.high]);
    const chip = areas.find(area => !taken.some(other => isOver(area, other))) ?? areas[0]!;
    taken.push(chip);
    return [{ zone, limits, isOnGround, top, foot, text, chip }];
  });
}
function areaArt({ scale: { hi }, w }: Paper, { zone, limits, isOnGround, top, foot }: Roof): string {
  const limit = isOnGround ? 'top' : 'foot';
  const edge = isOnGround && limits[1] >= hi ? null : limit;
  return shapes.zoneArt(zone.kind, { x: GUTTER, width: w - GUTTER, top, foot, edge });
}
function chipArt({ view, hits }: Paper, { zone, limits, isOnGround, text, chip: [left, top, right] }: Roof): string {
  const plate = { x: left, y: top, width: right - left, height: CHIP.high, round: 6 };
  const art =
    rect('zone-plate', plate, { zone: zone.kind }) +
    words('on-zone', (left + right) / 2, top + CHIP.base, text, { size: 'sm', anchor: 'middle' });
  return zoneChip(view.format, zone, limits, isOnGround, art, { hits, box: plate });
}
export const roofAreas = (paper: Paper, roofs: readonly Roof[]): string =>
  roofs.map(roof => areaArt(paper, roof)).join('');
export const roofChips = (paper: Paper, roofs: readonly Roof[]): string =>
  roofs.map(roof => chipArt(paper, roof)).join('');
/** `marks` are on the areas and below the chips. */
export const roofsArt = (paper: Paper, roofs: readonly Roof[], marks = ''): string =>
  roofAreas(paper, roofs) + marks + roofChips(paper, roofs);
