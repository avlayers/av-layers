/** The picture of an hour at a place, with the units, limits and verdict of the pilot. */
import { callText, isWarning, limitsOver, signed, windVerdict, type CheckId, type Spot } from '@av/pilot';
import { paintField, paintNow, shapes, type NowFrame } from '@av/sky';
import { drawing, group, rect, words } from '@av/sky/svg';
import { iconAt } from '@av/ui';
import { airspaceAt } from '../core/airspace.ts';
import type { Assessment } from '../core/assessment.ts';
import { landingWind } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { airOf, placeOf, strainAt } from './place.ts';
import { PICTURE_H } from './sheet.ts';
import { wing } from './wing.ts';
import { zoneWords } from './zones.ts';

interface PictureStyle {
  /** For two pictures of one place on a page. */
  readonly id?: string;
  readonly w?: number;
  readonly h?: number;
  /** Without numbers and signs. */
  readonly bare?: boolean;
  /** Heights with their unit, for people who do not have the app. */
  readonly hasUnits?: boolean;
  /** Drawn on top, for example a measured wind. */
  readonly over?: string;
}

/** Airspace that starts at the ground: its class and top. A tap opens the cut through it. */
function closedAirspace(spot: Spot, w: number, h: number): string {
  const zone = airspaceAt(spot);
  if (!zone) return '';
  const room = limitsOver(zone, spot.alt);
  const text = zoneWords(zone, room, true, z => heightText(z, spot));
  const wide = shapes.widthOf(text, 'md') + 34;
  const [x, y] = [w / 2 - wide / 2, h - 29];
  const is = { zone: zone.kind };
  const art =
    rect('zone-plate', { x, y, width: wide, height: 23, round: 7 }, is) +
    iconAt('air', x + 15, y + 11.5, 'sm') +
    words('on-zone', x + 27, y + 16.5, text, { size: 'md' });
  return group('zone-chip tap', art, {
    act: `zone:${zone.id}`,
    hold: `${zone.name}, from the ground to ${format().altitude(room[1])} above the sea`
  });
}

type Marks = NowFrame['marks'];
/** Checks with one number in the picture. */
const MARKED = ['aloft', 'cloud', 'lift', 'land', 'lee', 'shear'] as const satisfies readonly (CheckId & keyof Marks)[];
function marksOf({ call: { checks }, facts }: Assessment): Marks {
  const failed = checks.flatMap(({ id, verdict, value }) =>
    isWarning(verdict) && MARKED.some(name => name === id) ? [[id, { verdict, value }] as const] : []
  );
  /* at launch the number is about the speed, and the arrow about the direction */
  const speed = facts?.wind ? windVerdict(limitsNow(), facts.wind.speed, facts.gust) : 'ok';
  const direction = checks.find(({ reason }) => reason === 'behind' || reason === 'across')?.verdict;
  return {
    ...(Object.fromEntries(failed) as Marks),
    ...(isWarning(speed) ? { wind: { verdict: speed } } : {}),
    ...(isWarning(direction) ? { from: { verdict: direction } } : {})
  };
}
function frameOf(spot: Spot, t: number, assessment: Assessment, unit: string): Omit<NowFrame, 'id' | 'w' | 'h'> {
  const { facts } = assessment;
  const landing = landingWind(spot, t);
  return {
    strain: strainAt(spot),
    height: z => heightText(z, spot) + unit,
    speed: format().wind,
    climb: format().climb,
    marks: marksOf(assessment),
    guessed: spot.guessed,
    ...(spot.flat ? {} : { sectors: spot.sectors }),
    ...(facts?.wind ? { launchWind: { ...facts.wind, gust: facts.gust } } : {}),
    ...(landing ? { landingWind: landing } : {})
  };
}
/** The contents of the picture, for a drawing that includes it. */
export function pictureArt(spot: Spot, t: number, assessment: Assessment, style: PictureStyle = {}): string {
  const { id = spot.id, w = 390, h = PICTURE_H, bare = false, hasUnits = false, over = '' } = style;
  const frame: NowFrame = {
    ...frameOf(spot, t, assessment, hasUnits ? ` ${format().units.height}` : ''),
    id: `p${id.replace(/\W/g, '')}`,
    w,
    h,
    bare,
    live: over
  };
  const air = airOf(spot, t);
  const place = placeOf(spot);
  const art = spot.flat
    ? paintField(air, place, {
        ...frame,
        rung: up => signed(up, format().up),
        tow: assessment.call.verdict !== 'no',
        wing: wing(1.9)
      })
    : paintNow(air, place, frame);
  return bare ? art : art + closedAirspace(spot, w, h);
}
export function picture(spot: Spot, t: number, assessment: Assessment, style: PictureStyle = {}): string {
  const { w = 390, h = PICTURE_H } = style;
  const label = `${spot.name}: ${callText(assessment.call)}`;
  return drawing('picture', { width: w, height: h, label }, pictureArt(spot, t, assessment, style));
}
