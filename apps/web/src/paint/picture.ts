/** The picture of an hour at a place, with the units, limits and verdict of the pilot. */
import { callText, directionCheck, isWarning, limitsOver, signed, type CheckId, type Spot } from '@av/pilot';
import { paintField, paintNow, shapes, type NowFrame } from '@av/sky';
import { drawingParts, rect, words, type DrawingParts, type Hits } from '@av/sky/svg';
import { airspaceAt, format, heightText, isAbove, strainNow, verdictAtLaunch, type Assessment } from '@av/state';
import { iconAt } from '@av/ui';
import { PICTURE_H, wing, zoneChip, zoneWords } from '@av/charts';
import { airOf, placeOf } from './place.ts';

interface PictureStyle {
  readonly hits?: Hits;
  readonly down?: number;
  /** For two pictures of one place on a page. */
  readonly id?: string;
  readonly w?: number;
  readonly h?: number;
  /** Numbers with their unit, for people who do not have the app. */
  readonly hasUnits?: boolean;
}

/** Airspace that starts at the ground: its class and top. A tap opens the cut through it. */
function closedAirspace(spot: Spot, w: number, h: number, { hits, down = 0 }: PictureStyle): string {
  const zone = airspaceAt(spot);
  if (!zone) return '';
  const room = limitsOver(zone, spot.alt);
  const text = zoneWords(format(), zone, room, true, isAbove(spot));
  const wide = shapes.widthOf(text, 'md') + 34;
  const [x, y] = [w / 2 - wide / 2, h - 29];
  const is = { zone: zone.kind };
  const box = { x, y, width: wide, height: 23, round: 7 };
  const art =
    rect('zone-plate', box, is) +
    iconAt('air', x + 15, y + 11.5, 'sm') +
    words('on-zone', x + 27, y + 16.5, text, { size: 'md' });
  return zoneChip(format(), zone, room, true, art, { hits, box: { ...box, y: y + down } });
}

type Marks = NowFrame['marks'];
/** Checks with one number in the picture. */
const MARKED = ['aloft', 'cloud', 'lee', 'shear'] as const satisfies readonly (CheckId & keyof Marks)[];
function marksOf({ call, facts }: Assessment): Marks {
  const failed = call.checks.flatMap(({ id, verdict, value }) =>
    isWarning(verdict) && MARKED.some(name => name === id) ? [[id, { verdict, value }] as const] : []
  );
  /* at launch the number is about the speed, and the arrow about the direction */
  const speed = facts?.wind ? verdictAtLaunch(facts.wind.speed, facts.gust) : 'ok';
  const direction = directionCheck(call)?.verdict;
  return {
    ...(Object.fromEntries(failed) as Marks),
    ...(isWarning(speed) ? { wind: { verdict: speed } } : {}),
    ...(isWarning(direction) ? { from: { verdict: direction } } : {})
  };
}
function frameOf(spot: Spot, assessment: Assessment, hasUnits: boolean): Omit<NowFrame, 'id' | 'w' | 'h'> {
  const { facts } = assessment;
  const { units, wind, gust, climb, climbRate } = format();
  return {
    strain: strainNow(),
    height: z => heightText(z, spot) + (hasUnits ? ` ${units.height}` : ''),
    speed: wind,
    gust,
    ...(hasUnits ? { speedUnit: units.wind } : {}),
    climb: hasUnits ? climbRate : climb,
    marks: marksOf(assessment),
    ...(facts?.wind ? { launchWind: { ...facts.wind, gust: facts.gust } } : {})
  };
}
/** The contents of the picture, for a drawing that includes it. */
export function pictureArt(spot: Spot, t: number, assessment: Assessment, style: PictureStyle = {}): string {
  const { id = spot.id, w = 390, h = PICTURE_H, hasUnits = false } = style;
  const frame: NowFrame = {
    ...frameOf(spot, assessment, hasUnits),
    id: `p${id.replace(/\W/g, '')}`,
    w,
    h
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
  return art + closedAirspace(spot, w, h, style);
}
export function picture(spot: Spot, t: number, assessment: Assessment, style: PictureStyle = {}): DrawingParts {
  const { w = 390, h = PICTURE_H } = style;
  const label = `${spot.name}: ${callText(assessment.call)}`;
  return drawingParts('', { width: w, height: h, label }, pictureArt(spot, t, assessment, style));
}
