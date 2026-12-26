/** Light, layers of cloud and lines on the slopes of the 3D view at one moment. */
import { MAX_LAYERS, type Conditions, type Layer } from '@av/map/relief';
import type { LatLon } from '@av/pilot';
import { isCeiling, isStormy, isWet, stormCloud, type Air } from '@av/sky';
import { by } from '@av/sky/math';
import { solarPosition } from '@av/solar';
import { msOf } from '../../core/clock.ts';
import { isDarkPage } from '../../core/state.ts';

/** Higher inversions do not matter for the valley, m. */
const LOW_INVERSION = 3600;
/** Least cover of a layer that is drawn, 0 to 1. */
const THIN = 0.06;
/** A freezing level above this is not drawn, m. */
const FREEZES = 3500;

/** The fog, and the cloud layers with the greatest cover. High cloud only makes the sky grey. */
function layersOf({ fog, decks, hour }: Air): readonly Layer[] {
  const mist = fog === null ? [] : [{ base: hour.ground, top: fog, cover: 1 }];
  const clouds = decks
    .filter(({ cover, level }) => cover > THIN && level !== 'high')
    .map(({ lo, hi, cover }): Layer => ({ base: lo, top: hi, cover }));
  return [...mist, ...clouds.sort(by(({ cover }) => -cover))].slice(0, MAX_LAYERS);
}
/** 0 for a clear sky, 1 for a grey one. */
function dullness({ decks, unplaced, storm, highCloud, thermalCloud }: Air): number {
  const covers = [...decks, ...unplaced].map(({ cover }) => cover);
  return Math.max(
    ...covers.map(cover => cover * 0.85),
    isStormy(storm) ? 0.85 : 0,
    highCloud * 0.35,
    (thermalCloud?.cover ?? 0) * 0.2
  );
}
function lidOf({ inversions }: Air): Conditions['inversion'] {
  const inversion = inversions.find(({ hi }) => hi < LOW_INVERSION);
  return inversion ? { at: inversion.onGround ? inversion.hi : inversion.lo, strength: inversion.strength } : null;
}
function linesOf({ lift, thermalCloud, freezingLevel, storm, decks }: Air): Conditions['lines'] {
  const hasLift = lift !== null && !isStormy(storm);
  const hasBase = thermalCloud !== null && !decks.some(({ cover }) => isCeiling(cover));
  return [hasLift ? 1 : 0, hasBase ? 0.8 : 0, freezingLevel !== null && freezingLevel < FREEZES ? 0.85 : 0];
}

/** Without a forecast there is only the light. */
const NOTHING: Omit<Conditions, 'sun' | 'isDark' | 'heights'> = {
  overcast: 0,
  isRaining: false,
  inversion: null,
  layers: [],
  storm: null,
  lines: [0, 0, 0]
};
interface Scene {
  readonly place: LatLon;
  readonly t: number;
  /** Null without a forecast. */
  readonly air: Air | null;
  readonly heights: Conditions['heights'];
  /** Lines on the slopes for the top of the lift, cloud base and freezing level. */
  readonly hasLines: boolean;
}
export function conditionsOf({ place, t, air, heights, hasLines }: Scene): Conditions {
  const sun = solarPosition(place.lat, place.lon, msOf(t));
  const plain = { ...NOTHING, sun: { height: sun.elevationDeg, from: sun.azimuthDeg }, isDark: isDarkPage(), heights };
  if (!air) return plain;
  return {
    ...plain,
    overcast: dullness(air),
    isRaining: isWet(air.hour.rain),
    inversion: lidOf(air),
    layers: layersOf(air),
    storm: isStormy(air.storm) ? stormCloud(air).lo : null,
    lines: hasLines ? linesOf(air) : NOTHING.lines
  };
}
