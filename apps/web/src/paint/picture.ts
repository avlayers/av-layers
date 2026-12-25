/** This hour at this place, drawn by @av/sky. Here it only learns the pilot's units, limits and call. */
import type { Airspace } from '@av/feed';
import { sayCall, warns, type Call, type Spot } from '@av/pilot';
import { paintField, paintNow, shapes, type NowFrame } from '@av/sky';
import { f } from '@av/sky/math';
import { escapeText, iconAt } from '@av/ui';
import { isDark } from '../core/state.ts';
import { heightText, landingWind, shutAt, U, type Look } from '../core/world.ts';
import { airOf, placeOf, skyLimits } from './place.ts';
import { PICTURE_H } from './text.ts';
import { wing } from './wing.ts';

interface PictureStyle {
  /** Tells two pictures of one place on one page apart. */
  readonly id?: string;
  readonly w?: number;
  readonly h?: number;
  /** Only the scene: no numbers, no signs. */
  readonly bare?: boolean;
  /** Extra drawing on top, for example the measured wind. */
  readonly over?: string;
}

/** `D ` before heights of class D airspace. */
export const zoneTag = ({ cls }: Pick<Airspace, 'cls'>): string => (cls ? `${cls} ` : '');
export const zoneInk = ({ kind }: Pick<Airspace, 'kind'>): string => shapes.ZONES[kind].ink;

const LETTER = 7.6;
/** Airspace that starts at the ground: its class and its top, and a tap for the cut through it. */
function shutChip(spot: Spot, w: number, h: number): string {
  const zone = shutAt(spot);
  if (!zone) return '';
  const words = `${zoneTag(zone)}0–${heightText(zone.high, spot)}`;
  const wide = words.length * LETTER + 36;
  const x = w / 2 - wide / 2;
  const y = h - 29;
  const name = escapeText(zone.name);
  return (
    `<g data-act="zone:${name}" role="button" aria-label="${name}, from the ground to ${U().altitude(zone.high)}" class="tap">` +
    `<rect x="${f(x)}" y="${y}" width="${f(wide)}" height="23" rx="7" fill="${zoneInk(zone)}" stroke="#fff" stroke-width="1.500"/>` +
    iconAt('air', x + 7, y + 3.5, 16, '#fff', 2.4) +
    `<text x="${f(x + 27)}" y="${y + 16.5}" font-size="14" font-weight="760" fill="#fff" letter-spacing="-.2">${words}</text></g>`
  );
}

/** What the call warns of is marked where it is in the scene. */
const marksOf = ({ checks }: Call): NowFrame['marks'] =>
  Object.fromEntries(checks.flatMap(({ id, verdict }) => (warns(verdict) ? [[id, verdict]] : [])));
function frameOf(spot: Spot, t: number, { call, facts }: Look, w: number, h: number): Omit<NowFrame, 'id'> {
  const landing = landingWind(spot, t);
  return {
    w,
    h,
    limits: skyLimits(),
    night: isDark(),
    height: z => heightText(z, spot),
    speed: U().wind,
    marks: marksOf(call),
    guessed: spot.guessed,
    ...(spot.flat ? {} : { sectors: spot.sectors }),
    ...(facts?.wind ? { launchWind: { ...facts.wind, gust: facts.gust } } : {}),
    ...(landing ? { landingWind: landing } : {})
  };
}
export function picture(spot: Spot, t: number, look: Look, style: PictureStyle = {}): string {
  const { id = spot.id, w = 390, h = PICTURE_H, bare = false, over = '' } = style;
  const frame: NowFrame = { ...frameOf(spot, t, look, w, h), id: `p${id.replace(/\W/g, '')}`, bare, live: over };
  const air = airOf(spot, t);
  const place = placeOf(spot);
  const field = { ...frame, rung: U().up, tow: look.call.verdict !== 'no', wing: wing(1.9) };
  const art = spot.flat ? paintField(air, place, field) + over : paintNow(air, place, frame);
  const words = `${escapeText(spot.name)}: ${sayCall(look.call)}`;
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${words}">${art}${bare ? '' : shutChip(spot, w, h)}</svg>`;
}
