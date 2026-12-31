/** One hour at one place: what every part of the picture is drawn from. */
import { solarPosition } from '@av/solar';
import { liftStep, type DrawnSize } from '@av/tokens';
import { NO_GUSTS, type Place } from '../../hour.ts';
import { by, clamp, type Wind } from '../../math.ts';
import { windAt, type Air, type Lift } from '../../read/index.ts';
import { isCeiling, isStormy, RULES } from '../../rules.ts';
import { plate, plateWidth, ROOM } from '../../shapes/index.ts';
import { sideOf, type Side } from '../../slope.ts';
import type { Strain } from '../../strain.ts';
import { group, widthOf, words, type Data } from '../../svg.ts';
import { isTall, nowGeo, type NowGeo } from './geo.ts';

export type Failed = 'care' | 'no';
/** A check that failed, with the value that decided if it is known: a height, m above the sea, or a speed, m/s. */
export interface Mark {
  readonly verdict: Failed;
  readonly value?: number | undefined;
}
export interface NowFrame {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly strain: Strain;
  /** Numbers in the units of the pilot. */
  readonly height: (m: number) => string;
  readonly speed: (ms: number) => string;
  /** Unit after the wind on launch; none by default. */
  readonly speedUnit?: string;
  readonly climb: (ms: number) => string;
  /** Checks that failed. Their numbers are on a plate; a wrong direction (`from`) colours the compass. */
  readonly marks: { readonly [name in 'wind' | 'from' | 'aloft' | 'cloud' | 'lee' | 'shear']?: Mark };
  /** Wind on launch as the host judged it. By default it is read from the levels. */
  readonly launchWind?: Wind & { readonly gust: number | null };
}

/** Wind on launch, and its numbers. */
export interface LaunchWind {
  readonly own: Wind | null;
  readonly speed: number;
  readonly side: Side;
  readonly speedText: string;
  readonly gustText: string;
  readonly width: number;
}
export interface Light {
  readonly storm: boolean;
  /** Night or storm. */
  readonly dark: boolean;
  /** For the stylesheet: the colours of the sky, and the dark look for everything on it. */
  readonly look: Data;
}
/** Sky colours follow sun elevation. The daylight verdict uses civil twilight in @av/pilot. */
const LIGHT_DEG = { nightBelow: -5, dayFrom: 7 } as const;
export function lightOf({ storm: level, hour }: Air, { lat, lon }: Place): Light {
  const sun = solarPosition(lat, lon, hour.at).elevationDeg;
  const storm = isStormy(level);
  const light = sun < LIGHT_DEG.dayFrom ? 'dusk' : 'day';
  const dark = sun < LIGHT_DEG.nightBelow ? 'night' : storm && 'storm';
  return { storm, dark: !!dark, look: { light: dark || light, look: !!dark && 'dark' } };
}
/** Cloud in the picture, m above the sea. */
interface Layer {
  readonly lo: number;
  readonly hi: number;
  readonly cover: number;
  readonly level: 'low' | 'mid';
  readonly isLens?: boolean | undefined;
}
export interface Scene extends Light {
  readonly air: Air;
  readonly place: Place;
  readonly frame: NowFrame;
  readonly geo: NowGeo;
  readonly launchY: number;
  readonly tall: boolean;
  /** Most of the sky is covered. */
  readonly grey: boolean;
  /** Lowest first. */
  readonly layers: readonly Layer[];
  readonly inCloud: boolean;
  readonly wind: LaunchWind;
}

/** Omit the second number for a small gust spread, m/s. */
const GUST_SPREAD_MPS = 0.7;
export function launchWindOf({ hour }: Air, place: Place, { launchWind, speed, speedUnit }: NowFrame): LaunchWind {
  const own = launchWind ?? (hour.u === null || hour.v === null ? null : windAt(hour, place.launch));
  const strength = own?.speed ?? 0;
  const given = launchWind ? launchWind.gust : hour.gust;
  const speedText = speed(strength);
  const gustsOf = (gust: number) => (gust - strength < GUST_SPREAD_MPS ? '' : speed(gust));
  const gusts = given === null ? NO_GUSTS : gustsOf(Math.max(given, strength));
  const gustText = [gusts, speedUnit].filter(Boolean).join(' ');
  return {
    own,
    speed: strength,
    side: own ? sideOf(own.from, place) : 'front',
    speedText,
    gustText,
    width: plateWidth(speedText, { size: 'xl', small: gustText })
  };
}

/** Layers that reach into the picture, or decided the check. Cumulus with their base below launch surround it like one. */
function layersOf(
  { decks, cumulus, thermalCloud }: Air,
  { launch }: Place,
  geo: NowGeo,
  { marks: { cloud } }: NowFrame
): readonly Layer[] {
  const layers = decks.flatMap(({ lo, hi, cover, level, isLens }) =>
    level !== 'high' && (hi > geo.lo || hi === cloud?.value) ? [{ lo, hi, cover, level, isLens }] : []
  );
  const around: Layer[] =
    cumulus === null || launch <= cumulus - RULES.baseMargin
      ? []
      : [{ lo: cumulus, hi: Math.max(thermalCloud?.hi ?? 0, launch + 150), cover: 1, level: 'low' }];
  return [...around, ...layers].sort(by(({ lo }) => lo));
}
export function sceneOf(air: Air, place: Place, frame: NowFrame): Scene {
  const geo = nowGeo(place, air, frame.w, frame.h);
  const layers = layersOf(air, place, geo, frame);
  const { launch } = place;
  return {
    ...lightOf(air, place),
    air,
    place,
    frame,
    geo,
    launchY: geo.y(launch),
    tall: isTall(frame.h),
    grey: [...air.unplaced, ...layers].some(({ cover }) => cover > RULES.coverGrey),
    layers,
    inCloud:
      layers.some(({ cover, lo, hi }) => isCeiling(cover) && launch > lo - RULES.baseMargin && launch < hi) ||
      (air.fog !== null && launch < air.fog),
    wind: launchWindOf(air, place, frame)
  };
}

interface NumberLook {
  readonly verdict?: Failed | undefined;
  readonly anchor?: 'start' | 'middle' | 'end';
  readonly size?: DrawnSize;
  /** Not on the sky. */
  readonly on?: 'cloud' | undefined;
  readonly lift?: string;
  /** A smaller number after it. */
  readonly small?: string;
}
/** Width of a number and the smaller one after it, px. */
const numberWidth = (text: string, size: DrawnSize, small = ''): number =>
  widthOf(text, size) + (small ? widthOf(small, 'sm') + 3 : 0);
/** A number, moved sideways where it would leave the picture. That of a failed check is on a plate. */
export function number({ w }: NowFrame, at: number, y: number, text: string, look: NumberLook = {}): string {
  const { verdict, anchor = 'start', size = 'lg', on, lift, small } = look;
  const wide = verdict ? plateWidth(text, { size }) : numberWidth(text, size, small);
  const left = at - { start: 0, middle: wide / 2, end: wide }[anchor];
  const x = clamp(left, 4, Math.max(4, w - 4 - wide));
  if (verdict) return plate(x, y, text, { verdict, size });
  return words('number', x + wide / 2, y, text, { size, on, lift, anchor: 'middle' }, small);
}
export type Climbs = Pick<Lift, 'climb' | 'top'>;
export const liftWidth = (frame: NowFrame, { climb, top }: Climbs): number =>
  numberWidth(frame.height(top), 'md', frame.climb(climb));
/** The top of the lift, with the climb rate beside it, around `x`. */
export const liftNumber = (frame: NowFrame, x: number, y: number, { climb, top }: Climbs): string =>
  number(frame, x, y, frame.height(top), {
    anchor: 'middle',
    size: 'md',
    lift: liftStep(climb),
    small: frame.climb(climb)
  });
/** The wind on launch with its gusts, from the left edge `x` on. */
export function windNumber({ speedText, gustText }: LaunchWind, x: number, y: number, verdict?: Failed): string {
  return verdict
    ? plate(x, y, speedText, { size: 'xl', small: gustText, verdict })
    : words('number', x + ROOM, y, speedText, { size: 'xl' }, gustText);
}
/** What the picture of a tow field has too. */
export type Sky = Pick<Scene, 'air' | 'storm' | 'dark' | 'frame'>;
/** Parts of a picture that have a number or a sign, so that a screen can explain them (`data-part`). */
export type PartName = 'compass' | 'wind' | 'aloft' | 'lift' | 'cloud' | 'cloud-top' | 'lee';
export const part = (name: PartName, art: string): string => art && group('', art, { part: name });
/** The arrow over the ridge takes the room of other numbers. A lee that is only possible has none. */
export const isLee = ({ frame: { marks } }: Pick<Scene, 'frame'>): boolean => marks.lee?.verdict === 'no';
/** The number of the lift makes room for the one of a wind that is a no. */
export const hidesLift = ({ frame: { marks } }: Pick<Scene, 'frame'>): boolean =>
  [marks.wind, marks.from, marks.lee].some(mark => mark?.verdict === 'no');
/** The verdict of a cloud height: only the height that decided has one. */
export const cloudVerdict = ({ frame: { marks } }: Scene, z: number): Failed | undefined =>
  marks.cloud?.value === z ? marks.cloud.verdict : undefined;
