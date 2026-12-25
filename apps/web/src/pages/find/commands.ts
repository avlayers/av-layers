/** Commands that go to a search result. */
import { valueOf, type Found } from '@av/feed';
import { latLon, squareAround, xy, type LatLon, type Pos } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { feed } from '../../core/feed.ts';
import { openPane, showMap } from '../../core/navigation.ts';
import { act, define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { flyTo, lookAt } from '../../map/camera.ts';
import { locate } from '../../places/locate.ts';
import { PLACE_SCALE, requestPlace } from '../../places/open.ts';
import { placeIn } from './coords.ts';
import { foundNow } from './found.ts';

/** The command for a place: `go-town:47.2,11.4,Innsbruck`. */
export const goTo = (kind: Found['kind'], { lat, lon }: LatLon, name = ''): string =>
  `go-${kind}:${lat},${lon},${name}`;
interface Goal extends LatLon {
  readonly at: Pos;
  readonly name: string;
}
function goalIn(text: string): Goal {
  const [lat = '', lon = '', ...name] = text.split(',');
  const place = { lat: Number(lat), lon: Number(lon) };
  return { ...place, at: xy(place.lat, place.lon), name: name.join(',') };
}
/** The highest ground is searched within this distance of the name of a summit, world units, at this resolution, m. */
const BESIDE = 4;
const GRID = 40;
function highestNear(at: Pos): Pos {
  const relief = valueOf(feed().relief(squareAround(at, BESIDE * 2), GRID));
  const side = 2 * BESIDE + 1;
  const around = Array.from({ length: side * side }, (_, i): Pos => [
    at[0] + (i % side) - BESIDE,
    at[1] + Math.floor(i / side) - BESIDE
  ]);
  return minBy(around, place => -(relief?.at(...place) ?? -Infinity)) ?? at;
}
/** Scale of the map at a result, px per unit. */
const CLOSE = { launch: PLACE_SCALE, spot: 2, town: 1.5, summit: 1.6 };

define({
  search(text) {
    S.query = text;
  },
  'find-near'() {
    S.query = '';
    locate(() => {});
  },
  /** The typed position, or the first result. */
  'go-first'() {
    const at = placeIn(S.query);
    const first = valueOf(foundNow())?.[0];
    if (at) act(goTo('spot', at));
    else if (first) act(goTo(first.kind, first.place, first.name));
  },
  'go-launch'(text) {
    const { lat, lon, at, name } = goalIn(text);
    showMap();
    requestPlace({ lat, lon }, { name });
    flyTo(at, Math.max(S.map.k, CLOSE.launch));
  },
  'go-spot'(text) {
    const { lat, lon, at } = goalIn(text);
    showMap();
    requestPlace({ lat, lon });
    flyTo(at, CLOSE.spot);
  },
  'go-town'(text) {
    openPane('board');
    S.board = 'view';
    lookAt(goalIn(text).at, CLOSE.town);
  },
  'go-summit'(text) {
    const { at, name } = goalIn(text);
    const top = highestNear(at);
    showMap();
    requestPlace(latLon(top), { name });
    flyTo(top, CLOSE.summit);
  }
});
