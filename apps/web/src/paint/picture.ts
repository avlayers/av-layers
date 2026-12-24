/** This hour at this place, drawn by @av/sky. Here it only learns the pilot's units, limits and call. */
import { paintField, paintNow, shapes, type Mark, type NowFrame } from '@av/sky';
import { f } from '@av/sky/math';
import type { Airspace } from '@av/feed';
import { sayCall, type CheckId, type Spot } from '@av/pilot';
import { escapeText, iconAt } from '@av/ui';
import { heightText, landingWind, shutAt, U, type Look } from '../core/world.ts';
import { isDark } from '../core/state.ts';
import { wing } from './hills.ts';
import { airOf, placeOf, skyLimits } from './place.ts';
import { PICTURE_H } from './text.ts';

interface PictureStyle {
  readonly id?: string;
  readonly w?: number;
  readonly h?: number;
  /** Only the scene: no numbers, no signs. */
  readonly bare?: boolean;
  /** Extra drawing on top, for example the measured wind. */
  readonly over?: string;
}

/** `D ` before heights of class D airspace. */
export const zoneTag = (zone: Pick<Airspace, 'cls'>): string => (zone.cls ? `${zone.cls} ` : '');
export const zoneInk = (zone: Pick<Airspace, 'kind'>): string => shapes.ZONES[zone.kind].ink;

/** Airspace that starts at the ground: its class and its top, and a tap for the cut through it. */
function shutChip(spot: Spot, w: number, h: number): string {
  const zone = shutAt(spot);
  if (!zone) return '';
  const words = `${zoneTag(zone)}0–${heightText(zone.high, spot)}`;
  const wide = words.length * 7.6 + 36;
  const x = w / 2 - wide / 2;
  const y = h - 29;
  const name = escapeText(zone.name);
  return `<g data-act="zone:${name}" role="button" aria-label="${name}, from the ground to ${U().altitude(zone.high)}" class="tap"><rect x="${f(x)}" y="${y}" width="${f(wide)}" height="23" rx="7" fill="${zoneInk(zone)}" stroke="#fff" stroke-width="1.500"/>${iconAt('air', x + 7, y + 3.5, 16, '#fff', 2.4)}<text x="${f(x + 27)}" y="${y + 16.5}" font-size="14" font-weight="760" fill="#fff" letter-spacing="-.2">${words}</text></g>`;
}

export function picture(spot: Spot, t: number, look: Look, style: PictureStyle = {}): string {
  const { w = 390, h = PICTURE_H, bare = false, over = '' } = style;
  const { call, facts } = look;
  const format = U();
  const landing = landingWind(spot, t);
  const mark = (id: CheckId): Mark | undefined => {
    const verdict = call.checks.find(check => check.id === id)?.verdict;
    return verdict === 'no' || verdict === 'care' ? verdict : undefined;
  };
  const marks = Object.fromEntries(
    (['wind', 'cloud', 'land', 'lee'] as const).flatMap(id => {
      const is = mark(id);
      return is ? [[id, is]] : [];
    })
  );
  const frame: NowFrame = {
    id: `p${(style.id ?? spot.id).replace(/\W/g, '')}`,
    w,
    h,
    limits: skyLimits(),
    night: isDark(),
    bare,
    height: z => heightText(z, spot),
    speed: format.wind,
    marks: { ...marks, ...(mark('lift') === 'care' ? { lift: 'care' as const } : {}) },
    ...(spot.flat ? {} : { sectors: spot.sectors }),
    guessed: spot.guessed,
    ...(facts?.wind ? { launchWind: { ...facts.wind, gust: facts.gust } } : {}),
    ...(landing ? { landingWind: landing } : {}),
    live: over
  };
  const air = airOf(spot, t);
  const place = placeOf(spot);
  const art = spot.flat
    ? paintField(air, place, {
        ...frame,
        rung: a => format.rise(a).split(' ')[0]!,
        tow: call.verdict !== 'no',
        wing: wing(1.9)
      }) + over
    : paintNow(air, place, frame);
  const words = `${escapeText(spot.name)}: ${sayCall(call)}`;
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${words}">${art}${bare ? '' : shutChip(spot, w, h)}</svg>`;
}
