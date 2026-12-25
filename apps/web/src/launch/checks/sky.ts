/** Cloud above launch, rain and storms, and the lift. */
import { stormCheck, warns, type Facts, type Verdict } from '@av/pilot';
import { liftTone, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { NO_BAR, skyOf, type Bar } from '../../core/bar.ts';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { heightText, U, type Look } from '../../core/world.ts';
import { checkOf, EDGE, GUTTER, limitLine, sign, verdictFill } from '../../paint/chart.ts';
import { weather } from '../../paint/weather.ts';
import { dot, numberOf, verdictOf, type Day, type Row } from './row.ts';

/** Heights of the row around the launch, m. */
const BELOW = 450;
const ABOVE = 1500;
const LAYER = '#8796a9';
/** Fill, edge and shade of cumulus that stands too low. */
const TONES: Readonly<Partial<Record<Verdict, readonly [string, string, string]>>> = {
  no: ['#e9a7a1', 'var(--wm-no)', '#d98880'],
  care: ['#f9d98f', '#b47a00', '#f0c35c']
};
/** How far the base of the cloud is above the launch, which is the thick line. */
export function cloudRow(day: Day): Row {
  const { spot, looks, here, w, hours } = day;
  const high = 48;
  const share = (z: number): number => clamp((z - spot.alt + BELOW) / (ABOVE + BELOW));
  const cloud = ({ call, facts }: Look, i: number, yAt: (z: number) => number): string => {
    const verdict = checkOf(call, 'cloud');
    const x = hours.at(HOURS[i]!);
    const heap = facts?.air.heap;
    if (facts?.deck) {
      const top = yAt(facts.deck.hi);
      const deep = Math.max(3, yAt(facts.deck.lo) - top);
      return `<rect x="${f(x - hours.wide / 2)}" y="${f(top)}" width="${f(hours.wide + 0.4)}" height="${f(deep)}" fill="${warns(verdict) ? verdictFill(verdict) : LAYER}"/>`;
    }
    if (!heap) return '';
    const size = clamp(heap.cover * 1.5);
    const tones = verdict && TONES[verdict];
    const style = tones
      ? ` style="--wm-cloud:${tones[0]};--wm-cloud-edge:${tones[1]};--wm-cloud-shade:${tones[2]}"`
      : '';
    return `<g${style}>${shapes.cloud(x, yAt(heap.lo), 12 + 9 * size, 6 + 5 * size, { seed: HOURS[i]! })}</g>`;
  };
  const number = (y: number): string => {
    const base = here.facts?.deck?.lo ?? here.facts?.base ?? null;
    if (base !== null) return numberOf(day, y, 'cloud', heightText(base, spot));
    const isClear = verdictOf(day, 'cloud') === 'ok';
    return isClear ? numberOf(day, y, 'cloud', '', { icon: 'check' }) : numberOf(day, y, 'cloud', '?');
  };
  return {
    high,
    draw(y) {
      const yAt = (z: number): number => y + high - share(z) * (high - 12);
      const ground = f(yAt(spot.alt));
      return {
        art:
          sign('cloud', y, high, 'Cloud above launch', verdictOf(day, 'cloud')) +
          looks.map((look, i) => cloud(look, i, yAt)).join('') +
          `<path d="M${GUTTER} ${ground}H${w - EDGE}" stroke="var(--wm-ground)" stroke-width="3"/><circle cx="${GUTTER}" cy="${ground}" r="4.200" fill="var(--wm-on-strong)" stroke="var(--wm-on-care)" stroke-width="2"/>`,
        number: number(y + high / 2 - 2)
      };
    }
  };
}

/** Less rain than this is none, mm/h. */
const DRY = 0.15;
const isStormy = (facts: Facts | null): boolean => facts !== null && stormCheck(facts).reason !== null;
export function rainRow(day: Day): Row {
  const { looks, here, hours } = day;
  const high = 22;
  const wet = looks.map(({ facts }): Bar => {
    const sky = skyOf(facts);
    return { ...NO_BAR, sky: sky >= 2 ? sky : 0 };
  });
  /* a storm that may come has a hollow bolt; one that is there hangs in the sky of the row */
  const hour = ({ facts }: Look, i: number, y: number): string => {
    const x = hours.at(HOURS[i]!);
    if (isStormy(facts) && wet[i]!.sky !== 3) return shapes.bolt(x, y + 11, 0.8, true);
    return wet[i]!.sky ? '' : dot(x, y);
  };
  const number = (y: number): string => {
    const rain = here.facts?.rain ?? null;
    if (isStormy(here.facts)) return numberOf(day, y, 'rain', rain === null ? '?' : '', { icon: 'storm' });
    if (rain === null) return numberOf(day, y, 'rain', '?');
    return rain > DRY ? numberOf(day, y, 'rain', rain.toFixed(1)) : numberOf(day, y, 'rain', '', { icon: 'check' });
  };
  return {
    high,
    draw: y => ({
      art:
        sign('rain', y, high, 'Rain and storms', verdictOf(day, 'rain')) +
        weather(wet, GUTTER, hours.wide, y, y + high + 1, true) +
        looks.map((look, i) => hour(look, i, y)).join(''),
      number: number(y + high / 2)
    })
  };
}

/** The climb that fills the row, and the one that begins to show, m/s. */
const STRONGEST = 3.7;
const WEAKEST = 0.2;
type Point = readonly [x: number, y: number];
/** A smooth line that never goes under the ground of its row. */
function hillPath(points: readonly Point[], ground: number): string {
  const held = (y: number): string => f(Math.min(ground, y));
  let d = `M${f(points[0]![0])} ${f(points[0]![1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [b, c] = [points[i]!, points[i + 1]!];
    const a = points[i - 1] ?? b;
    const e = points[i + 2] ?? c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${held(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${held(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}
/** The climb rate, as the same hill of lift as in the sky. */
export function climbRow(day: Day): Row {
  const { spot, looks, here, w, hours } = day;
  const high = 48;
  const limit = S.limits.climb;
  const id = `climb-${spot.id.replace(/\W/g, '')}`;
  const climbs = looks.map(({ facts }) => facts?.climb ?? 0);
  const colours = climbs
    .map((climb, i) => `<stop offset="${((i + 0.5) / HOURS.length).toFixed(3)}" stop-color="${liftTone(climb)}"/>`)
    .join('');
  const say = (climb: number | null | undefined): string => {
    if (climb == null) return '?';
    return climb < WEAKEST ? '0' : U().climb(climb);
  };
  return {
    high,
    draw(y) {
      const ground = y + high;
      const points = climbs.map((climb, i): Point => [
        hours.at(HOURS[i]!),
        ground - (climb < WEAKEST ? 0 : clamp(climb / STRONGEST)) * high
      ]);
      return {
        art:
          sign('lift', y, high, 'Climb rate. Dotted: your limit', verdictOf(day, 'lift')) +
          `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${GUTTER}" x2="${w - EDGE}" y1="0" y2="0">${colours}</linearGradient></defs>` +
          `<path d="${hillPath(points, ground)}V${f(ground)}H${f(points[0]![0])}Z" fill="url(#${id})"/>` +
          (limit < STRONGEST ? limitLine(ground - (limit / STRONGEST) * high, w) : ''),
        number: numberOf(day, y + high / 2, 'lift', say(here.facts?.climb))
      };
    }
  };
}
