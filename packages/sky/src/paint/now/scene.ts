/** One hour at one place: what every part of the picture is drawn from. */
import { solarPosition } from '@av/solar';
import type { TypeSize } from '@av/tokens';
import type { Place } from '../../hour.ts';
import { angleBetween, clamp } from '../../math.ts';
import { windAt, type Air } from '../../read/index.ts';
import { isStormy, RULES } from '../../rules.ts';
import { plate, plateWidth } from '../../shapes/index.ts';
import type { Strain } from '../../strain.ts';
import { widthOf, words, type Data } from '../../svg.ts';
import { isTall, nowGeo, type NowGeo } from './geo.ts';

type Failed = 'care' | 'no';
export interface NowFrame {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly strain: Strain;
  /** Numbers in the units of the pilot. */
  readonly height: (m: number) => string;
  readonly speed: (ms: number) => string;
  /** Checks that failed. Their numbers are on a plate. */
  readonly marks: {
    readonly wind?: Failed;
    readonly cloud?: Failed;
    readonly lift?: Failed;
    readonly land?: Failed;
    readonly lee?: Failed;
    readonly shear?: Failed;
  };
  /** Directions the launch works in: eight sectors from north, 2 good, 1 possible, 0 no. */
  readonly sectors?: readonly number[];
  readonly guessed?: boolean;
  /** Without numbers. */
  readonly bare?: boolean;
  /** Wind on launch and on the landing as the host judged them. By default it is read from the levels. */
  readonly launchWind?: { readonly speed: number; readonly from: number; readonly gust: number | null };
  readonly landingWind?: { readonly speed: number; readonly from: number };
  /** Drawn on top, for example a measured wind. */
  readonly live?: string;
}

/** Wind on launch, and the text beside its arrow. */
interface LaunchWind {
  readonly own: { readonly speed: number; readonly from: number } | null;
  readonly speed: number;
  /** It blows onto the slope. */
  readonly isUphill: boolean;
  readonly speedText: string;
  readonly gustText: string;
  readonly width: number;
  /** Length of the arrow, px. */
  readonly arrowLength: number;
}
export interface Light {
  readonly storm: boolean;
  /** Night or storm. */
  readonly dark: boolean;
  /** For the stylesheet: the colours of the sky, and the dark look for everything on it. */
  readonly look: Data;
}
export function lightOf({ storm: level, hour }: Air, { lat, lon }: Place): Light {
  const sun = solarPosition(lat, lon, hour.at).elevationDeg;
  const storm = isStormy(level);
  const light = sun < 7 ? 'dusk' : 'day';
  const dark = sun < -5 ? 'night' : storm && 'storm';
  return { storm, dark: !!dark, look: { light: dark || light, look: !!dark && 'dark' } };
}
/** Cloud in the picture, m above the sea. */
interface Layer {
  readonly lo: number;
  readonly hi: number;
  readonly cover: number;
  readonly level: 'low' | 'mid';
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

function launchWindOf({ hour }: Air, place: Place, { launchWind, speed }: NowFrame): LaunchWind {
  const own = launchWind ?? (hour.u === null || hour.v === null ? null : windAt(hour, place.launch));
  const strength = own?.speed ?? 0;
  const given = launchWind ? launchWind.gust : hour.gust;
  const speedText = speed(strength);
  const gustsOf = (gust: number) => (gust - strength < 0.7 ? '' : speed(gust));
  const gustText = given === null ? '?' : gustsOf(Math.max(given, strength));
  return {
    own,
    speed: strength,
    isUphill: own && place.faces !== null ? angleBetween(own.from, place.faces) < 90 : true,
    speedText,
    gustText,
    width: plateWidth(speedText, { size: 'xl', small: gustText }),
    arrowLength: clamp(20 + strength * 3.6, 24, 48)
  };
}

/** A cloud base this little above a launch hides it, m. */
const FRAYED = 25;
/** Layers that reach into the picture. Cumulus with their base below launch surround it like one. */
function layersOf({ decks, cumulus, thermalCloud }: Air, { launch }: Place, geo: NowGeo): readonly Layer[] {
  const layers = decks.flatMap(({ lo, hi, cover, level }) =>
    level !== 'high' && hi > geo.lo ? [{ lo, hi, cover, level }] : []
  );
  if (cumulus === null || launch <= cumulus - FRAYED) return layers;
  return [{ lo: cumulus, hi: Math.max(thermalCloud?.hi ?? 0, launch + 150), cover: 1, level: 'low' }, ...layers];
}
export function sceneOf(air: Air, place: Place, frame: NowFrame): Scene {
  const geo = nowGeo(place, air, frame.w, frame.h);
  const layers = layersOf(air, place, geo);
  const { launch } = place;
  return {
    ...lightOf(air, place),
    air,
    place,
    frame,
    geo,
    launchY: geo.y(launch),
    tall: isTall(frame.h),
    grey: air.unplaced.length > 0 || layers.some(({ cover }) => cover > 0.8),
    layers,
    inCloud:
      layers.some(({ cover, lo, hi }) => cover > RULES.coverBroken && launch > lo - FRAYED && launch < hi) ||
      (air.fog !== null && launch < air.fog),
    wind: launchWindOf(air, place, frame)
  };
}

interface NumberLook {
  readonly verdict?: Failed | undefined;
  readonly anchor?: 'start' | 'middle' | 'end';
  readonly size?: TypeSize;
  /** On a surface other than the sky. */
  readonly on?: 'cloud' | 'ground' | undefined;
  readonly lift?: string;
}
/** A number, moved sideways where it would leave the picture. That of a failed check is on a plate. */
export function number({ frame: { w } }: Scene, at: number, y: number, text: string, look: NumberLook = {}): string {
  const { verdict, anchor = 'start', size = 'lg', on, lift } = look;
  const wide = verdict ? plateWidth(text, { size }) : widthOf(text, size);
  const left = at - { start: 0, middle: wide / 2, end: wide }[anchor];
  const x = clamp(left, 4, Math.max(4, w - 4 - wide));
  if (verdict) return plate(x, y, text, { verdict, size });
  return words('number', x + wide / 2, y, text, { size, on, lift, anchor: 'middle' });
}
