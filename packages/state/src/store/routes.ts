/** Routes: the open one and its speed, in the format of v1, and the saved ones. */
import {
  ROUTE_CONTROLLED_KEY,
  ROUTE_KEY,
  ROUTE_MODE_KEY,
  ROUTE_SPEED_KEY,
  compatibleRoute,
  routeRecord,
  storedRoute
} from '@av/versions';
import { decodeLine, encodePoints, isWithin, kmh, ROUTE_SPEEDS, toKmh } from '@av/pilot';
import { perObject } from '@av/air/cache';
import { ownSpeed, S, type SavedRoute } from '../state.ts';
import { ownValue } from './borrowed.ts';
import { fieldsOf, Rows, type Entry } from './storage.ts';

const encoded = perObject(encodePoints);
/** Borrow a line and its warning together, even if a link only changes the warning. */
function openRoute() {
  const { points, controlled } = S.route.beforeDrag ?? S.route;
  return points.length > 1 ? routeRecord(encoded(points), !!controlled) : null;
}
const OPEN = 'route';
export const routesNow = () => ({ [OPEN]: openRoute() });

function routeIn(row: unknown): SavedRoute | null {
  const { id, name, route, controlled } = fieldsOf(row);
  if (typeof id !== 'string' || typeof name !== 'string' || typeof route !== 'string') return null;
  const points = decodeLine(route);
  return points && { id, name, points, controlled: controlled === 'include' ? controlled : undefined };
}
const saved = new Rows(routeIn);
export const ROUTES: readonly Entry[] = [
  {
    key: ROUTE_KEY,
    isUserData: true,
    obsoleteKey: ROUTE_CONTROLLED_KEY,
    forStorage: compatibleRoute,
    write: () => ownValue(OPEN, openRoute()),
    read(text, store) {
      const route = storedRoute(text, store);
      if (!route) return;
      const points = decodeLine(route.line);
      if (!points) return;
      S.route.points = points;
      S.route.controlled = route.controlled ? 'include' : undefined;
    }
  },
  {
    key: ROUTE_SPEED_KEY,
    write: () => String(Math.round(toKmh(ownSpeed(S).speed) * 10) / 10),
    read(text) {
      const speed = kmh(Number(text));
      if (isWithin(speed, ROUTE_SPEEDS)) S.route.speed = speed;
    }
  },
  {
    key: ROUTE_MODE_KEY,
    write: () => (ownSpeed(S).overGround ? 'ground' : 'air'),
    read(text) {
      S.route.overGround = text === 'ground';
    }
  },
  {
    key: 'wm.routes.v1',
    isShared: true,
    isUserData: true,
    merge: saved.merge(route => route.id),
    write: () => saved.write(S.routes.map(({ points, ...row }) => ({ ...row, route: encoded(points) }))),
    read(text) {
      S.routes = saved.read(text);
    }
  }
];
