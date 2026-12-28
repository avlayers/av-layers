/** Daylight: dawn, dusk and night, and the shade of thick cloud. */
import { solarPosition } from '@av/solar';
import { clamp, HOUR_MS, mix, smoothstep } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { isStormy } from '../../rules.ts';
import { gradient, rect, type Stop } from '../../svg.ts';
import type { Paper } from './paper.ts';

/** What lies over the sky at an hour, and how much of it, 0 to 1. */
type Shade = (hour: number) => readonly [name: string, share: number];

function atMs(airs: readonly Air[], hour: number): number {
  const first = airs[0].hour;
  if (airs.length === 1 || hour <= first.hour) return first.at + (hour - first.hour) * HOUR_MS;
  const last = airs[airs.length - 1].hour;
  if (hour >= last.hour) return last.at + (hour - last.hour) * HOUR_MS;
  let i = 0;
  while (i < airs.length - 2 && airs[i + 1].hour.hour < hour) i++;
  const a = airs[i].hour;
  const b = airs[i + 1].hour;
  const span = b.hour - a.hour;
  return span > 0 ? mix(a.at, b.at, (hour - a.hour) / span) : a.at;
}
function sunlight({ airs, place }: Paper): Shade {
  return hour => {
    const sun = solarPosition(place.lat, place.lon, atMs(airs, hour)).elevationDeg;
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

const STOPS = 24;
export function light(paper: Paper): string {
  const { id, left, right, top, floor, from, to } = paper;
  const wash = (name: string, shade: Shade): string => {
    const stops = Array.from({ length: STOPS + 1 }, (_, i): Stop => {
      const [what, share] = shade(mix(from, to, i / STOPS));
      return [what, i / STOPS, { share }];
    });
    const sheet = rect('', { x: left, y: top, width: right - left, height: floor + 8 }, { fill: name });
    return gradient(name, stops, { x1: left, x2: right }) + sheet;
  };
  return wash(`${id}a`, sunlight(paper)) + wash(`${id}b`, gloom(paper));
}
