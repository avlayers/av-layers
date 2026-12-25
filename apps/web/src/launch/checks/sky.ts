/** Cloud above launch, rain and storms, and the lift. */
import { warns, type Check, type CheckId, type Verdict } from '@av/pilot';
import { liftTone, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { NO_BAR, skyOf, type Bar } from '../../core/bar.ts';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { heightText, U, type Look } from '../../core/world.ts';
import { checkOf, EDGE, GUTTER, limitLine, sign, verdictFill } from '../../paint/chart.ts';
import { weather } from '../../paint/weather.ts';
import { blindHours, dot, isChecked, numberOf, verdictOf, type Day, type Row } from './row.ts';

const CLOUD: readonly CheckId[] = ['cloud'];
/** Heights of the row around the launch, m. */
const BELOW = 450;
const ABOVE = 1500;
const LAYER = '#8796a9';
/** Fill, edge and shade of cumulus that stands too low. */
const TONES: Readonly<Partial<Record<Verdict, readonly [string, string, string]>>> = {
  no: ['#e9a7a1', 'var(--wm-no)', '#d98880'],
  care: ['#f9d98f', '#b47a00', '#f0c35c']
};
const cloudCheckOf = ({ call }: Look): Check | undefined => call.checks.find(({ id }) => id === 'cloud');
/** Every cloud of an hour around the launch; the one that decides the call has its colour. */
function cloudsIn(look: Look, x: number, wide: number, yAt: (z: number) => number): string {
  const { air } = look.facts ?? {};
  const { verdict, z } = cloudCheckOf(look) ?? {};
  if (!air) return '';
  const { fog, layers, heap } = air;
  const layer = (lo: number, hi: number, cover: number): string => {
    const top = yAt(hi);
    const deep = Math.max(3, yAt(lo) - top);
    const isIt = warns(verdict) && (z === lo || z === hi);
    return `<rect x="${f(x - wide / 2)}" y="${f(top)}" width="${f(wide + 0.4)}" height="${f(deep)}" fill="${isIt ? verdictFill(verdict) : LAYER}" fill-opacity="${f(cover)}"/>`;
  };
  const tones = verdict && z === heap?.lo && TONES[verdict];
  const style = tones ? ` style="--wm-cloud:${tones[0]};--wm-cloud-edge:${tones[1]};--wm-cloud-shade:${tones[2]}"` : '';
  const size = clamp((heap?.cover ?? 0) * 1.5);
  return (
    (fog === null ? '' : layer(-Infinity, fog, 1)) +
    layers.map(({ lo, hi, cover }) => layer(lo, hi, cover)).join('') +
    (heap ? `<g${style}>${shapes.cloud(x, yAt(heap.lo), 12 + 9 * size, 6 + 5 * size, { seed: x })}</g>` : '')
  );
}
/** How far cloud is above the launch, which is the thick line. */
export function cloudRow(day: Day): Row {
  const { spot, looks, here, w, hours } = day;
  const high = 48;
  const share = (z: number): number => clamp((z - spot.alt + BELOW) / (ABOVE + BELOW));
  const number = (y: number): string => {
    const { verdict, z = null } = cloudCheckOf(here) ?? {};
    if (z !== null) return numberOf(day, y, CLOUD, heightText(z, spot));
    return verdict === 'ok' ? numberOf(day, y, CLOUD, '', { icon: 'check' }) : numberOf(day, y, CLOUD, '?');
  };
  return {
    high,
    draw(y) {
      const yAt = (z: number): number => y + high - share(z) * (high - 12);
      const ground = f(yAt(spot.alt));
      return {
        art:
          sign('cloud', y, high, 'Cloud above launch', verdictOf(day, CLOUD)) +
          looks.map((look, i) => cloudsIn(look, hours.at(HOURS[i]!), hours.wide, yAt)).join('') +
          blindHours(day, y + high, look => isChecked(look, CLOUD)) +
          `<path d="M${GUTTER} ${ground}H${w - EDGE}" stroke="var(--wm-ground)" stroke-width="3"/><circle cx="${GUTTER}" cy="${ground}" r="4.200" fill="var(--wm-on-strong)" stroke="var(--wm-on-care)" stroke-width="2"/>`,
        number: number(y + high / 2 - 2)
      };
    }
  };
}

const WET: readonly CheckId[] = ['storm', 'rain'];
/** Less rain than this is none, mm/h. */
const DRY = 0.15;
const hasStorm = ({ call }: Look): boolean => warns(checkOf(call, ['storm']));
export function rainRow(day: Day): Row {
  const { looks, here, hours } = day;
  const high = 22;
  const wet = looks.map(({ facts }): Bar => {
    const sky = skyOf(facts);
    return { ...NO_BAR, sky: sky >= 2 ? sky : 0 };
  });
  /* a storm that may come has a hollow bolt; one that is there hangs in the sky of the row */
  const hour = (look: Look, i: number, y: number): string => {
    const x = hours.at(HOURS[i]!);
    if (hasStorm(look) && wet[i]!.sky !== 3) return shapes.bolt(x, y + 11, 0.8, true);
    return wet[i]!.sky || !isChecked(look, WET) ? '' : dot(x, y);
  };
  const number = (y: number): string => {
    const rain = here.facts?.rain ?? null;
    const own = verdictOf(day, WET);
    if (hasStorm(here)) return numberOf(day, y, WET, '', { icon: 'storm' });
    if (rain !== null && rain > DRY) return numberOf(day, y, WET, rain.toFixed(1));
    if (own === 'ok') return numberOf(day, y, WET, '', { icon: 'check' });
    return warns(own) ? numberOf(day, y, WET, '', { icon: 'rain' }) : numberOf(day, y, WET, '?');
  };
  return {
    high,
    draw: y => ({
      art:
        sign('rain', y, high, 'Rain and storms', verdictOf(day, WET)) +
        weather(wet, GUTTER, hours.wide, y, y + high + 1, true) +
        looks.map((look, i) => hour(look, i, y)).join('') +
        blindHours(day, y + high, look => isChecked(look, WET)),
      number: number(y + high / 2)
    })
  };
}

const CLIMB: readonly CheckId[] = ['lift'];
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
          sign('lift', y, high, 'Climb rate. Dotted: your limit', verdictOf(day, CLIMB)) +
          `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${GUTTER}" x2="${w - EDGE}" y1="0" y2="0">${colours}</linearGradient></defs>` +
          `<path d="${hillPath(points, ground)}V${f(ground)}H${f(points[0]![0])}Z" fill="url(#${id})"/>` +
          blindHours(day, ground, look => isChecked(look, CLIMB)) +
          (limit < STRONGEST ? limitLine(ground - (limit / STRONGEST) * high, w) : ''),
        number: numberOf(day, y + high / 2, CLIMB, say(here.facts?.climb))
      };
    }
  };
}
