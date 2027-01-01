/** The search results for the typed text. */
import { distanceM } from '@av/contracts/geometry';
import { lackOf, mapReading, ready, valueOf, type Found, type Reading } from '@av/feed';
import { latLon, placeId, type LatLon, type Spot } from '@av/pilot';
import { feed, positionNow, S, type Command } from '@av/state';

/** The command for a place: `go-town:47.2,11.4,Innsbruck`. */
export const goTo = (kind: Found['kind'], { lat, lon }: LatLon, name = ''): Command =>
  `go-${kind}:${lat},${lon},${name}`;

export interface Result extends Found {
  /** The command that opens it. */
  readonly act: Command;
  /** Distance, m. */
  readonly away: number;
  readonly isSaved: boolean;
}
/** The nearest results come first: near the pilot, or else near the centre of the map. */
export function foundNow(): Reading<readonly Result[]> {
  const centre = latLon(positionNow() ?? [S.map.x, S.map.y]);
  const resultOf = (found: Found): Result => ({
    ...found,
    act: goTo(found.kind, found.place, found.name),
    away: distanceM(centre, found.place),
    isSaved: false
  });
  const savedResult = ({ id, kind, name, area, lat, lon }: Spot): Result => ({
    ...resultOf({ kind: kind === 'pin' ? 'spot' : 'launch', name, area, place: { lat, lon } }),
    act: `open:${id}`,
    isSaved: true
  });
  const found = feed().find(S.query, centre);
  const saved = S.query.trim() ? [] : S.saved.map(savedResult).sort((a, b) => a.away - b.away);
  if (!saved.length) return mapReading(found, all => all.map(resultOf));
  const listed = new Set(saved.map(({ place }) => placeId(place)));
  const others = (valueOf(found) ?? []).filter(({ place }) => !listed.has(placeId(place)));
  return ready([...saved, ...others.map(resultOf)], lackOf(found));
}
export const findsSummits = (): boolean => feed().finds.includes('summit');
