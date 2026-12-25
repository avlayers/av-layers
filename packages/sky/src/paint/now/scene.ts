/** One hour at one place, looked at once: every part of the picture works from this. */
import { solarPosition } from '@av/solar';
import type { Place } from '../../hour.ts';
import { INK } from '../../ink.ts';
import { clamp, f, turn } from '../../math.ts';
import { windAt, type Air, type Deck } from '../../read/index.ts';
import { isStormy, RULES } from '../../rules.ts';
import type { Limits } from '../../strain.ts';
import { isTall, nowGeo, type NowGeo } from './geo.ts';

type Mark = 'care' | 'no';
export interface NowFrame {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly limits: Limits;
  /** Numbers the way this pilot reads them. */
  readonly height: (m: number) => string;
  readonly speed: (ms: number) => string;
  /** Checks that failed, so their number wears the colour of the call. */
  readonly marks: {
    readonly wind?: Mark;
    readonly cloud?: Mark;
    readonly lift?: Mark;
    readonly land?: Mark;
    readonly lee?: Mark;
  };
  /** Which directions the launch works in: eight sectors from north, 2 good, 1 possible, 0 no. */
  readonly sectors?: readonly number[];
  readonly guessed?: boolean;
  /** Without numbers. */
  readonly bare?: boolean;
  /** Wind on launch and on the landing as the host judged them. Left out, they are read from the levels. */
  readonly launchWind?: { readonly speed: number; readonly from: number; readonly gust: number | null };
  readonly landingWind?: { readonly speed: number; readonly from: number };
  /** The host's own dark look: signs need their light colours. */
  readonly night?: boolean;
  /** Extra drawing on top, for example a measured wind. */
  readonly live?: string;
}

/** Wind on launch, with the words that will stand beside its arrow and the room they take. */
interface LaunchWind {
  readonly own: { readonly speed: number; readonly from: number } | null;
  readonly speed: number;
  /** It blows onto the slope. */
  readonly onto: boolean;
  readonly said: string;
  readonly gusts: string;
  readonly saidWide: number;
  readonly wide: number;
  /** Length of the arrow. */
  readonly reach: number;
}
/** What light the picture stands in, and the colours that read on it. */
export interface Light {
  readonly night: boolean;
  readonly dusk: boolean;
  readonly storm: boolean;
  /** Night or a storm: signs and numbers turn light. */
  readonly dark: boolean;
  readonly ink: string;
  /** Behind numbers. */
  readonly paper: string;
}
export function lightOf({ storm: thunder, hour }: Air, { lat, lon }: Place): Light {
  const sun = solarPosition(lat, lon, hour.at).elevationDeg;
  const night = sun < -5;
  const storm = isStormy(thunder);
  const dark = night || storm;
  return {
    night,
    dusk: !night && sun < 7,
    storm,
    dark,
    ink: dark ? INK.white : INK.ink,
    paper: dark ? INK.nightLow : INK.skyLow
  };
}
export interface Scene extends Light {
  readonly air: Air;
  readonly place: Place;
  readonly frame: NowFrame;
  readonly geo: NowGeo;
  readonly launchY: number;
  readonly tall: boolean;
  /** Closed cloud over the picture. */
  readonly grey: boolean;
  /** Low and middle layers that reach into the picture, lowest first. */
  readonly low: readonly Deck[];
  readonly inCloud: boolean;
  readonly wind: LaunchWind;
}

function launchWindOf({ hour }: Air, place: Place, { launchWind, speed }: NowFrame): LaunchWind {
  const own = launchWind ?? (hour.u === null || hour.v === null ? null : windAt(hour, place.launch));
  const strength = own?.speed ?? 0;
  const given = launchWind ? launchWind.gust : hour.gust;
  const said = speed(strength);
  const gustsOf = (gust: number) => (gust - strength < 0.7 ? '' : speed(gust));
  const gusts = given === null ? '?' : gustsOf(Math.max(given, strength));
  const saidWide = said.length * 11.6;
  return {
    own,
    speed: strength,
    onto: own && place.faces !== null ? turn(own.from, place.faces) < 90 : true,
    said,
    gusts,
    saidWide,
    wide: saidWide + gusts.length * 8.6 + 5,
    reach: clamp(20 + strength * 3.6, 24, 48)
  };
}

export function sceneOf(air: Air, place: Place, frame: NowFrame): Scene {
  const geo = nowGeo(place, air, frame.w, frame.h);
  const low = air.decks.filter(({ level, hi }) => level !== 'high' && hi > geo.lo);
  return {
    ...lightOf(air, place),
    air,
    place,
    frame,
    geo,
    launchY: geo.y(place.launch),
    tall: isTall(frame.h),
    grey: Math.max(0, ...low.map(({ cover }) => cover)) > 0.8,
    low,
    inCloud:
      low.some(({ cover, lo, hi }) => cover > RULES.coverBroken && place.launch > lo - 25 && place.launch < hi) ||
      (air.fog !== null && place.launch < air.fog),
    wind: launchWindOf(air, place, frame)
  };
}

interface Look {
  readonly mark?: Mark;
  readonly anchor?: 'start' | 'middle' | 'end';
  readonly size?: number;
  readonly ink?: string;
}
/** A number. It never leaves the picture, however long it is in feet, and a check that failed puts it on a plate. */
export function label(
  { frame: { w }, ink: own, paper }: Scene,
  at: number,
  y: number,
  text: string,
  { mark, anchor = 'start', size = 17, ink }: Look = {}
): string {
  const wide = text.length * size * 0.6 + 10;
  const from = at - { start: 0, middle: wide / 2, end: wide }[anchor];
  const x = clamp(from, 2, Math.max(2, w - 2 - wide));
  if (!mark)
    return `<text x="${f(at + x - from)}" y="${f(y)}" font-size="${size}" font-weight="740" fill="${ink ?? own}" text-anchor="${anchor}" letter-spacing="-.2" stroke="${ink === INK.white ? INK.textHalo : paper}" stroke-width="3.5" stroke-opacity=".6" paint-order="stroke" stroke-linejoin="round">${text}</text>`;
  const no = mark === 'no';
  return `<rect x="${f(x)}" y="${f(y - size * 0.98)}" width="${f(wide)}" height="${f(size * 1.3)}" rx="${no ? 3 : 7}" fill="${no ? INK.no : INK.careFill}"/><text x="${f(x + wide / 2)}" y="${f(y)}" font-size="${size}" font-weight="760" fill="${no ? INK.white : INK.deep}" text-anchor="middle">${text}</text>`;
}
