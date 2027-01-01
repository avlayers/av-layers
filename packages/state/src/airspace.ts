/** Airspace over a place. */
import { lackOf, mapReading, valueOf, type Airspace, type Reading } from '@av/feed';
import { isUnder, squareAround, zoneOnGround, zoneOver, type Heights, type Pos, type Spot } from '@av/pilot';
import { feed } from './feed.ts';

export const zonesOver = (at: Pos): Reading<readonly Airspace[]> =>
  mapReading(feed().airspace(squareAround(at, 1)), zones => zones.filter(zone => isUnder(zone, at)));
export interface KnownZones {
  readonly zones: readonly Airspace[];
  /** False while zones may be missing. */
  readonly hasAllZones: boolean;
}
const NO_ZONES: readonly Airspace[] = [];
export const knownZones = (reading: Reading<readonly Airspace[]>): KnownZones => ({
  zones: valueOf(reading) ?? NO_ZONES,
  hasAllZones: lackOf(reading) === null
});
/** The worst zone for a pilot; null for none, undefined if not all zones are known. */
type Met = Airspace | null | undefined;
function met(reading: Reading<readonly Airspace[]>, worst: (zones: readonly Airspace[]) => Airspace | null): Met {
  const { zones, hasAllZones } = knownZones(reading);
  return worst(zones) ?? (hasAllZones ? null : undefined);
}
/** At a launch. */
export const airspaceAt = ({ at, alt }: Spot, reading = zonesOver(at)): Met =>
  met(reading, zones => zoneOnGround(at, alt, zones));
/** Between two heights above the sea. */
export const airspaceBetween = (at: Pos, ground: number, heights: Heights, reading = zonesOver(at)): Met =>
  met(reading, zones => zoneOver(at, ground, heights, zones));
