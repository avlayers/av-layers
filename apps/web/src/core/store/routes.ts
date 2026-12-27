/** Routes: the open one and its speed, in the format of v1, and the saved ones. */
import { decodeLine, encodePoints, isWithin, kmh, ROUTE_SPEEDS, toKmh } from '@av/pilot';
import { S, type SavedRoute } from '../state.ts';
import { ownValue } from './borrowed.ts';
import { fieldsOf, Rows, type Entry } from './storage.ts';

/** The open route as text; null without one. */
function openRoute(): string | null {
  const { points } = S.route;
  return points.length > 1 ? encodePoints(points) : null;
}
/** The speed of the pilot. The route of a link can have another one. */
const ownSpeed = () => S.route.own ?? S.route;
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
    key: 'av.route.v1',
    write: () => ownValue(OPEN, openRoute()),
    read(text) {
      S.route.points = decodeLine(text ?? '') ?? S.route.points;
    }
  },
  {
    key: 'av.route.speed',
    write: () => String(Math.round(toKmh(ownSpeed().speed) * 10) / 10),
    read(text) {
      const speed = kmh(Number(text));
      if (isWithin(speed, ROUTE_SPEEDS)) S.route.speed = speed;
    }
  },
  {
    key: 'av.route.speedMode',
    write: () => (ownSpeed().overGround ? 'ground' : 'air'),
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
