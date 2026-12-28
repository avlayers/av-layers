/** Routes: the open one and its speed, in the format of v1, and the saved ones. */
import { ROUTE_KEY, ROUTE_MODE_KEY, ROUTE_SPEED_KEY } from '@av/versions';
import { decodeLine, encodePoints, isWithin, kmh, ROUTE_SPEEDS, toKmh } from '@av/pilot';
import { ownSpeed, S, type SavedRoute } from '../state.ts';
import { ownValue } from './borrowed.ts';
import { fieldsOf, Rows, type Entry } from './storage.ts';

/** The open route as text; null without one. */
function openRoute(): string | null {
  const { points } = S.route;
  return points.length > 1 ? encodePoints(points) : null;
}
const OPEN = 'route';
export const routesNow = () => ({ [OPEN]: openRoute() });

function routeIn(row: unknown): SavedRoute | null {
  const { id, name, route } = fieldsOf(row);
  if (typeof id !== 'string' || typeof name !== 'string' || typeof route !== 'string') return null;
  const points = decodeLine(route);
  return points && { id, name, points };
}
const saved = new Rows(routeIn);
export const ROUTES: readonly Entry[] = [
  {
    key: ROUTE_KEY,
    write: () => ownValue(OPEN, openRoute()),
    read(text) {
      S.route.points = decodeLine(text ?? '') ?? S.route.points;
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
    write: () => saved.write(S.routes.map(({ id, name, points }) => ({ id, name, route: encodePoints(points) }))),
    read(text) {
      S.routes = saved.read(text);
    }
  }
];
