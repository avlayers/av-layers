/** Airspace over a place. */
import { lackOf, mapReading, valueOf, type Airspace, type Reading } from '@av/feed';
import { isClosed, isRestrictive, isUnder, meetsGround, squareAround, type Pos, type Spot } from '@av/pilot';
import { feed } from './feed.ts';

export const zonesOver = (at: Pos): Reading<readonly Airspace[]> =>
  mapReading(feed().airspace(squareAround(at, 1)), zones => zones.filter(zone => isUnder(zone, at)));
export interface KnownZones {
  readonly zones: readonly Airspace[];
  /** False while zones may be missing. */
  readonly hasAllZones: boolean;
}
export const knownZones = (reading: Reading<readonly Airspace[]>): KnownZones => ({
  zones: valueOf(reading) ?? [],
  hasAllZones: lackOf(reading) === null
});
/** Airspace at the height of a launch; null for none, undefined if not all zones are known. */
export function airspaceAt({ at, alt }: Spot): Airspace | null | undefined {
  const { zones, hasAllZones } = knownZones(zonesOver(at));
  const met = zones.filter(zone => isRestrictive(zone) && meetsGround(zone, alt));
  return met.find(isClosed) ?? met[0] ?? (hasAllZones ? null : undefined);
}
