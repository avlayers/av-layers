import type { Spot } from './facts.ts';
import { xy, type LatLon } from './geo.ts';

/** Launches with a name such as "(Closed)" or "(no PG)" are closed. */
const CLOSED =
  /\b(?:closed|stengt for all flyving|no[\s-]*(?:pg|paragliding|paragliders?)|(?:hg|hang[\s-]*gliding|hang[\s-]*gliders?)[\s-]*only|(?:pg|paragliding|paragliders?)[\s-]*(?:prohibited|banned|forbidden|not[\s-]+allowed))\b/i;
export const isClosedByName = (name: string): boolean => CLOSED.test(name);

/** The id of a place without another one: its position. */
export const placeId = ({ lat, lon }: LatLon): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
interface Named extends LatLon {
  readonly id: string;
  readonly name: string;
  readonly area: string;
  readonly kind: Spot['kind'];
  readonly alt?: number;
  readonly closed?: boolean | null;
  readonly page?: string;
}
/** A place without its ground: without wind directions, and at 0 m unless its height is listed. */
export const bareSpot = ({ id, name, area, lat, lon, kind, page, alt = 0, closed = false }: Named): Spot => ({
  id,
  name,
  area,
  lat,
  lon,
  at: xy(lat, lon),
  alt,
  sectors: [],
  guessed: true,
  flat: false,
  faces: null,
  closed: isClosedByName(name) || closed,
  kind,
  ...(page ? { page } : {})
});
export const isBare = ({ sectors }: Pick<Spot, 'sectors'>): boolean => !sectors.length;
/** Without a height there is no call. No height is listed as 0 m. */
export const isOnlyNamed = (spot: Pick<Spot, 'sectors' | 'alt'>): boolean => isBare(spot) && spot.alt === 0;
