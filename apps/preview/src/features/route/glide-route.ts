import type { GeoPoint } from '@av/client';
import type { GlideFlight } from '../glide/glide-view';
import { clearanceM } from '../glide/glide-clearance';
import { lonNear, METRES_PER_DEGREE } from '../map/mercator';
import { MAX_TURNPOINTS, simplify } from './route-model';

/** Keep a bend only where the straight leg breaks terrain clearance, within the planner's turnpoint budget. */
export function glideRoute(
  { path }: GlideFlight,
  height?: (point: GeoPoint) => number,
  minArrival = 0
) {
  if (path.length < 2) return path.map(({ xy }) => ({ lon: lonNear(xy[0]!, 0), lat: xy[1]! }));
  const scale = Math.cos(path[0]!.xy[1]! * Math.PI / 180), startAlt = path[0]!.altitude;
  const clear = (first: number, last: number): boolean => {
    if (!height) return true;
    const a = path[first]!, b = path[last]!;
    const dx = (b.xy[0]! - a.xy[0]!) * scale * METRES_PER_DEGREE, dy = (b.xy[1]! - a.xy[1]!) * METRES_PER_DEGREE;
    const steps = Math.max(2, Math.ceil(Math.hypot(dx, dy) / 40));
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      const lon = a.xy[0]! + (b.xy[0]! - a.xy[0]!) * t, lat = a.xy[1]! + (b.xy[1]! - a.xy[1]!) * t;
      const alt = a.altitude + (b.altitude - a.altitude) * t;
      const ground = height({ lon: lonNear(lon, 0), lat });
      if (!Number.isFinite(ground) || alt - ground <= clearanceM(minArrival, startAlt - alt)) return false;
    }
    return true;
  };
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    if (last - first <= 1 || clear(first, last)) continue;
    const ax = path[first]!.xy[0]! * scale, ay = path[first]!.xy[1]!;
    const bx = path[last]!.xy[0]! * scale, by = path[last]!.xy[1]!;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let worst = -1, worstAt = first + 1;
    for (let i = first + 1; i < last; i++) {
      const px = path[i]!.xy[0]! * scale, py = path[i]!.xy[1]!;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > worst) { worst = d; worstAt = i; }
    }
    if (worst < 15 / METRES_PER_DEGREE) continue;
    keep[worstAt] = 1;
    stack.push([first, worstAt], [worstAt, last]);
  }
  let route: (readonly [number, number])[] = path.filter((_, i) => keep[i]).map(({ xy }) => [xy[0]! * scale, xy[1]!] as const);
  let tolerance = 60 / METRES_PER_DEGREE;
  while (route.length > MAX_TURNPOINTS) route = simplify(route, tolerance *= 2);
  return route.map(([x, lat]) => ({ lon: lonNear(x / scale, 0), lat }));
}
