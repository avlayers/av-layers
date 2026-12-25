/** Daylight: dawn, dusk and night, and the shade of thick cloud. */
import { solarPosition } from '@av/solar';
import { clamp, mix, smoothstep } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { isStormy } from '../../rules.ts';
import { gradient, rect, type Stop } from '../../svg.ts';
import type { Paper } from './paper.ts';

const HOUR_MS = 3_600_000;
/** What lies over the sky at an hour, and how much of it, 0 to 1. */
type Shade = (hour: number) => readonly [name: string, share: number];

function sunlight({ airs, place }: Paper): Shade {
  const midnight = airs[0].hour.at - airs[0].hour.hour * HOUR_MS;
  return hour => {
    const sun = solarPosition(place.lat, place.lon, midnight + hour * HOUR_MS).elevationDeg;
    return sun < -3 ? ['nightfall', smoothstep(-3, -14, sun)] : ['sunrise', 1 - smoothstep(-3, 9, sun)];
  };
}
/** How dark the sky of one hour is. */
function gloomOf({ storm, decks, highCloud, precipitation }: Air): number {
  if (isStormy(storm)) return 0.55;
  const thickest = Math.max(0, ...decks.map(({ cover, lo, hi }) => cover * clamp((hi - lo) / 900, 0.25, 1)));
  return clamp(0.42 * thickest + 0.14 * highCloud + (precipitation ? 0.15 : 0), 0, 0.5);
}
function gloom({ airs }: Paper): Shade {
  const known = airs.map(gloomOf);
  return hour => {
    let i = 0;
    while (i < airs.length - 2 && airs[i + 1].hour.hour < hour) i++;
    const next = Math.min(airs.length - 1, i + 1);
    return ['gloom', mix(known[i], known[next], smoothstep(airs[i].hour.hour, airs[next].hour.hour, hour))];
  };
}

export function light(paper: Paper): string {
  const { id, left, right, top, floor, from, to, small } = paper;
  const count = small ? 10 : 24;
  const wash = (name: string, shade: Shade): string => {
    const stops = Array.from({ length: count + 1 }, (_, i): Stop => {
      const [what, share] = shade(mix(from, to, i / count));
      return [what, i / count, { share }];
    });
    const sheet = rect('', { x: left, y: top, width: right - left, height: floor + 8 }, { fill: name });
    return gradient(name, stops, { x1: left, x2: right }) + sheet;
  };
  return wash(`${id}a`, sunlight(paper)) + wash(`${id}b`, gloom(paper));
}
