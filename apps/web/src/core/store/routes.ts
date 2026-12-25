/** Routes: the open one, in the format of v1, and the saved ones. */
import { decodeLine, encodePoints, type Pos } from '@av/pilot';
import { S, type SavedRoute } from '../state.ts';
import { fieldsOf, listIn, type Entry } from './storage.ts';

const textOf = (points: readonly Pos[]): string | null => (points.length > 1 ? encodePoints(points) : null);
/** The route of a link is not stored until the pilot changes it. */
let borrowed: { readonly own: string | null; readonly link: string | null } | null = null;
export function borrowRoute(change: () => void): void {
  const own = textOf(S.route.points);
  change();
  borrowed = { own, link: textOf(S.route.points) };
}

/** Rows in an unknown format are written back unchanged. */
let unreadable: readonly unknown[] = [];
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
      return borrowed && text === borrowed.link ? borrowed.own : text;
    },
    read(text) {
      S.route.points = decodeLine(text ?? '') ?? S.route.points;
    }
  },
  {
    key: 'wm.routes.v1',
    isShared: true,
    isUserData: true,
    write() {
      const rows = S.routes.map(({ id, name, points }) => ({ id, name, route: encodePoints(points) }));
      return rows.length || unreadable.length ? JSON.stringify([...rows, ...unreadable]) : null;
    },
    read(text) {
      const rows = listIn(text);
      S.routes = rows.flatMap(row => routeIn(row) ?? []);
      unreadable = rows.filter(row => !routeIn(row));
    }
  }
];
