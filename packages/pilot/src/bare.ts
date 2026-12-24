import type { Spot } from './facts.ts';
import { xy, type LatLon } from './geo.ts';

/** The catalogue has no field for it: pilots write "(Closed)" or "(no PG)" into the name. */
const CLOSED =
  /\b(?:closed|stengt for all flyving|no[\s-]*(?:pg|paragliding|paragliders?)|(?:hg|hang[\s-]*gliding|hang[\s-]*gliders?)[\s-]*only|(?:pg|paragliding|paragliders?)[\s-]*(?:prohibited|banned|forbidden|not[\s-]+allowed))\b/i;
export const isClosed = (name: string): boolean => CLOSED.test(name);

interface Named extends LatLon {
  readonly id: string;
  readonly name: string;
  readonly area: string;
  readonly kind: Spot['kind'];
  readonly page?: string;
}
/** A place by its name alone, until the ground under it is known. Nothing can be judged there. */
export const bareSpot = ({ id, name, area, lat, lon, kind, page }: Named): Spot => ({
  id,
  name,
  area,
  lat,
  lon,
  at: xy(lat, lon),
  alt: 0,
  sectors: [],
  guessed: true,
  flat: false,
  faces: null,
  closed: isClosed(name),
  kind,
  ...(page ? { page } : {})
});
export const isBare = (spot: Pick<Spot, 'sectors'>): boolean => !spot.sectors.length;
