/** Routes: the one on the map, which both apps have, and those the pilot kept. */
import { decodeLine, encodePoints, type Pos } from '@av/pilot';
import { S, type SavedRoute } from '../state.ts';
import { fieldsOf, listIn, type Entry } from './shelf.ts';

const textOf = (points: readonly Pos[]): string | null => (points.length > 1 ? encodePoints(points) : null);
/** The route of a link is on the map, but the pilot's own stays on the phone until he changes the line. */
let lent: { readonly his: string | null; readonly link: string | null } | null = null;
export function lendRoute(change: () => void): void {
  const his = textOf(S.route.points);
  change();
  lent = { his, link: textOf(S.route.points) };
}

let strange: readonly unknown[] = [];
function routeIn(row: unknown): SavedRoute | null {
  const { id, name, route } = fieldsOf(row);
  if (typeof id !== 'string' || typeof name !== 'string' || typeof route !== 'string') return null;
  const points = decodeLine(route);
  return points && { id, name, points };
}
export const ROUTES: readonly Entry[] = [
  {
    key: 'av.route.v1',
    write() {
      const text = textOf(S.route.points);
      return lent && text === lent.link ? lent.his : text;
    },
    read(text) {
      S.route.points = decodeLine(text ?? '') ?? S.route.points;
    }
  },
  {
    key: 'wm.routes.v1',
    isShared: true,
    isPrecious: true,
    write() {
      const rows = S.routes.map(({ id, name, points }) => ({ id, name, route: encodePoints(points) }));
      return rows.length || strange.length ? JSON.stringify([...rows, ...strange]) : null;
    },
    read(text) {
      const rows = listIn(text);
      S.routes = rows.flatMap(row => routeIn(row) ?? []);
      strange = rows.filter(row => !routeIn(row));
    }
  }
];
