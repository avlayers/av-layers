/** The part of the land on the screen: of the flat map, or of the 3D view while that covers the map. */
import type { Box, Pos } from '@av/pilot';
import { isDarkMap, S } from './state.ts';

/** An area, and the distance between two places in it at which the colours and the storms are read, world units. */
export interface Area {
  readonly box: Box;
  readonly step: number;
}
interface Seen extends Area {
  /** The same without a pane over it. */
  readonly whole: Box;
  /** In the middle, px per unit. */
  readonly scale: number;
  /** Direction of north, degrees clockwise. */
  readonly north: number;
  readonly isMoving: boolean;
  /** The land is dark, so texts on it are light. */
  readonly isDark: boolean;
  /** The painted terrain surface (excluding dusk tint) is dark, for selecting dark/light colour ramps. */
  readonly isSurfaceDark?: boolean;
  /** Whether a place is on the screen. */
  has(at: Pos): boolean;
}
const seen: { map: Seen | null; relief: Seen | null } = { map: null, relief: null };
/** The 3D view sets null when the flat map is visible again. */
export const setView = (which: keyof typeof seen, is: Seen | null): void => {
  seen[which] = is;
};
const now = (): Seen | null => seen.relief ?? seen.map;
export const isMapCovered = (): boolean => seen.relief !== null;

/** Also when it is about to return to an earlier section. */
export const isMapMoving = (): boolean => S.returnsTo !== null || (now()?.isMoving ?? false);
export const viewScale = (): number => now()?.scale ?? S.map.k;
export const isViewDark = (): boolean => now()?.isDark ?? isDarkMap();
export const isSurfaceDark = (): boolean => now()?.isSurfaceDark ?? now()?.isDark ?? isDarkMap();
export const viewNorth = (): number => now()?.north ?? 0;
export const isInView = (at: Pos): boolean => now()?.has(at) ?? false;
/** Half of the assumed extent before the map is drawn, world units. */
const HALF = { x: 200, y: 300 };
export const viewBox = (): Box => {
  const { x, y } = S.map;
  return now()?.box ?? [x - HALF.x, y - HALF.y, x + HALF.x, y + HALF.y];
};
/** The part of the land on the screen without a pane over it, so what is made for the view stays while a pane opens. */
export const wholeBox = (): Box => now()?.whole ?? viewBox();
export const viewArea = (): Area => ({ box: viewBox(), step: now()?.step ?? 0 });
