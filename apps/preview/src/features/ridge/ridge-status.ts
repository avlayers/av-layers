/** What the dock, Layers, Guide and the key say about Ridge without loading its drawing code. */
import type { DisplayUnits } from '@av/client';
import { displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import type { PreviewStore } from '../../stores/app-store';
import { HATCH, HATCH_GROUND, RidgeState, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS } from './ridge-rules';

/** Light ridge beats start below the thermal cutoff. From 0.6 m/s the two fields share colours. */
const climb = scalarLayer('thermal-velocity')!.stops.stone;
export const RIDGE_STOPS = [{ ...climb[0]!, at: 0.05 }, { ...climb[1]!, at: 0.1, a: 115 }, ...climb.slice(2)];
export const RIDGE_TOP_MPS = RIDGE_STOPS.at(-1)!.at;
export const climbGradient = `linear-gradient(90deg, ${RIDGE_STOPS.slice(1).map(stop => rgba([stop.r, stop.g, stop.b, stop.a])).join(', ')})`;

const hatchInk = (state: RidgeState) => rgba(HATCH[state]!);
const hatchGround = rgba(HATCH_GROUND);
/** The map's diagonal: 2 px every 8 px along a row, which is 1.4 px every 5.66 px across it. */
const hatchStripe = (deg: number, bands: string, period = 5.66) => `repeating-linear-gradient(${deg}deg, ${bands}, transparent 0 ${period}px)`;
// A narrower dark stroke drops out at 1× on a light key.
const hatchTwoTone = (deg: number) => hatchStripe(deg, `${hatchInk(RidgeState.TooStrong)} 0 1.4px, #ffffffe6 0 2.1px`);

/** The four Ridge hazard/status hatches shared by the live Ridge Key and Guide. */
export function ridgeHatchMarks(units: DisplayUnits, hatches = true) {
  return [
    { color: `${hatchTwoTone(45)}, ${hatchTwoTone(-45)}, ${hatchGround}`, label: `too strong ≥ ${displayedWindSpeed(TOO_STRONG_MPS, units)} ${windSpeedUnitLabel(units)} · gust ${displayedGustSpeed(TOO_STRONG_GUST_MPS, units)}` },
    { color: `${hatchStripe(45, `${hatchInk(RidgeState.Lee)} 0 1.4px`)}, ${hatchGround}`, label: 'lee' },
    { color: `${hatchStripe(0, `${hatchInk(RidgeState.Stable)} 0 1px`, 6)}, ${hatchGround}`, label: 'inversion', term: 'inversion' as const },
    { color: `radial-gradient(circle at 1px 1px, ${hatchInk(RidgeState.Unknown)} 1px, transparent 1.4px) 0 0 / 6px 6px, ${hatchGround}`, label: 'unknown' }
  ].slice(hatches ? 0 : -1);
}

/** Experimental branding shared by the Ridge key, point-card popup, Layers tile, dock tooltip and Help. */
export const RIDGE_EXPERIMENTAL_LABEL = 'Experimental';
export const RIDGE_EXPERIMENTAL_NOTE = 'Slope lift from terrain and wind · still calibrating';

/** Why Ridge draws nothing in view, or null. */
export function ridgeStatusFor(ridge: boolean, ridgeFar?: boolean, ridgeFailed?: boolean): string | null {
  return ridgeFar ? 'Zoom in to see ridge lift' : ridge && ridgeFailed ? 'Ridge didn\'t load' : null;
}

/** Why Ridge draws nothing in view, or null. */
export function ridgeStatus(store: PreviewStore): string | null {
  const notices = store.view.notices.value;
  return ridgeStatusFor(store.view.intent.value.ridge, notices.ridgeFar, notices.ridgeFailed);
}
