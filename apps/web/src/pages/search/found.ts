/** The search results for the typed text. */
import { lackOf, mapReading, ready, valueOf, type Found, type Reading } from '@av/feed';
import { distance, latLon, placeId, xy, type LatLon, type Pos, type Spot } from '@av/pilot';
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
const centre = (): Pos => positionNow() ?? [S.map.x, S.map.y];
const resultOf = (found: Found): Result => ({
  ...found,
  act: goTo(found.kind, found.place, found.name),
  away: distance(centre(), xy(found.place.lat, found.place.lon)),
  isSaved: false
});
const savedResult = ({ id, kind, name, area, lat, lon }: Spot): Result => ({
  ...resultOf({ kind: kind === 'pin' ? 'spot' : 'launch', name, area, place: { lat, lon } }),
  act: `open:${id}`,
  isSaved: true
});
/** Without text the saved places come first, then the launches around. */
export function foundNow(): Reading<readonly Result[]> {
  const found = feed().find(S.query, latLon(centre()));
  const saved = S.query.trim() ? [] : S.saved.map(savedResult).sort((a, b) => a.away - b.away);
  if (!saved.length) return mapReading(found, all => all.map(resultOf));
  const listed = new Set(saved.map(({ place }) => placeId(place)));
  const others = (valueOf(found) ?? []).filter(({ place }) => !listed.has(placeId(place)));
  return ready([...saved, ...others.map(resultOf)], lackOf(found));
}
export const findsSummits = (): boolean => feed().finds.includes('summit');
