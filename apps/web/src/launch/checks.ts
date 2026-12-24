/** Checks: every reason behind the call, for every hour of the day, with its number at the orange line. */
import { clamp, f } from '@av/sky/math';
import { liftTone, RULES, shapes } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { blankAt, escapeText } from '@av/ui';
import { valueOf } from '@av/feed';
import { stormCheck, type CheckId, type Facts, type Spot } from '@av/pilot';
import { dayLooks, heightText, landingAt, landingWind, shutAt, U, type Look } from '../core/world.ts';
import { skyOf } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { NO_BAR, weather } from '../paint/hills.ts';
import { zoneInk, zoneTag } from '../paint/picture.ts';
import { text } from '../paint/text.ts';
import {
  BAR,
  BAR_STRONG,
  chart,
  checkOf,
  EDGE,
  GUTTER,
  isHot,
  limitLine,
  nowOn,
  pill,
  rule,
  sign,
  verdictFill
} from './chart.ts';

const GAP = 7;
const STRONGEST = 3.7;
type Wind = readonly [mean: number, gust: number] | null;
const DEEP = { no: '#7e1510', care: '#a86c00' } as const;

export function checksChart(spot: Spot, w: number): string {
  const { limits } = S;
  const day = dayOf(S.t);
  const format = U();
  const looks = dayLooks(spot, day);
  const now = nowOn(w);
  const here = looks[now.i]!;
  const zone = shutAt(spot);
  const landing = landingAt(spot);
  const field = valueOf(landing);
  const landBlank = !spot.flat && landing.state === 'blank';
  const h = (spot.flat ? 242 : landBlank || !field ? 224 + (landBlank ? 44 : 0) : 268) + (zone ? 30 : 0);
  let numbers = '';
  const say = (y: number, words: string, id: CheckId, more: { small?: string; icon?: IconName } = {}) => {
    numbers += pill(now.x, y, now.side, words, { verdict: checkOf(here.call, id), ...more });
  };

  return chart(
    w,
    h,
    `Checks for ${escapeText(spot.name)}`,
    (hour, at) => {
      let out = '';
      let y = 4;
      const dot = (q: number) => `<circle cx="${f(at(q))}" cy="${f(y + 19)}" r="1.600" fill="${BAR}"/>`;
      const verdict = (look: Look, id: CheckId) => checkOf(look.call, id);
      const end = (high: number) => {
        out += rule(y + high + 2.5, w);
        y += high + GAP;
      };

      /* bars against a dotted limit; the lighter upper part is the gust */
      const bars = (
        high: number,
        icon: IconName,
        id: CheckId,
        name: string,
        limit: number,
        get: (known: Facts, i: number) => Wind
      ) => {
        const winds = looks.map(({ facts }, i) => facts && get(facts, i));
        const most = Math.max(limit * 1.45, ...winds.map(wind => wind?.[1] ?? 0));
        const foot = y + high;
        const up = (v: number) => (v / most) * (high - 3);
        const wide = hour - 4;
        out += sign(icon, y, high, name, verdict(here, id));
        winds.forEach((wind, i) => {
          if (!wind) {
            out += dot(HOURS[i]!);
            return;
          }
          const [mean, gust] = wind;
          const is = verdict(looks[i]!, id);
          const x = at(HOURS[i]!) - wide / 2;
          const whole = mean === gust;
          out += `<rect x="${f(x)}" y="${f(foot - up(gust))}" width="${f(wide)}" height="${f(up(gust))}" rx="3" fill="${whole && !isHot(is) ? BAR_STRONG : verdictFill(is)}"/>`;
          if (!whole)
            out += `<rect x="${f(x)}" y="${f(foot - up(mean))}" width="${f(wide)}" height="${f(up(mean))}" rx="3" fill="${is === 'no' || is === 'care' ? DEEP[is] : BAR_STRONG}"/>`;
        });
        out += limitLine(foot - up(limit), w);
        const wind = winds[now.i];
        say(
          y + high / 2,
          wind ? format.wind(wind[0]) : '?',
          id,
          id === 'wind' ? { small: here.facts?.gust == null ? '?' : format.wind(here.facts.gust) } : {}
        );
        end(high);
      };
      bars(
        46,
        'sock',
        'wind',
        'Wind on launch, gusts in the lighter part. Dotted: your limit',
        limits.gust,
        ({ wind, gust }) => wind && [wind.speed, gust === null ? wind.speed : Math.max(gust, wind.speed)]
      );

      {
        /* cloud: how far its base is above the launch, which is the thick line */
        const high = 48;
        const lo = spot.alt - 450;
        const hi = spot.alt + 1500;
        const yAt = (z: number) => y + high - ((clamp(z, lo, hi) - lo) / (hi - lo)) * (high - 12);
        const ground = yAt(spot.alt);
        out += sign('cloud', y, high, 'Cloud above launch', verdict(here, 'cloud'));
        looks.forEach(({ call, facts }, i) => {
          const is = checkOf(call, 'cloud');
          const x = at(HOURS[i]!);
          const heap = facts?.air.heap;
          if (facts?.deck)
            out += `<rect x="${f(x - hour / 2)}" y="${f(yAt(facts.deck.hi))}" width="${f(hour + 0.4)}" height="${f(Math.max(3, yAt(facts.deck.lo) - yAt(facts.deck.hi)))}" fill="${isHot(is) ? verdictFill(is) : '#8796a9'}"/>`;
          else if (heap) {
            const tone =
              is === 'no'
                ? ['#e9a7a1', 'var(--wm-no)', '#d98880']
                : is === 'care'
                  ? ['#f9d98f', '#b47a00', '#f0c35c']
                  : null;
            const size = clamp(heap.cover * 1.5);
            out += `<g${tone ? ` style="--wm-cloud:${tone[0]};--wm-cloud-edge:${tone[1]};--wm-cloud-shade:${tone[2]}"` : ''}>${shapes.cloud(x, yAt(heap.lo), 12 + 9 * size, 6 + 5 * size, { seed: HOURS[i]! })}</g>`;
          }
        });
        out += `<path d="M${GUTTER} ${f(ground)}H${w - EDGE}" stroke="var(--wm-ground)" stroke-width="3"/><circle cx="${GUTTER}" cy="${f(ground)}" r="4.200" fill="var(--wm-on-strong)" stroke="var(--wm-on-care)" stroke-width="2"/>`;
        const base = here.facts?.deck?.lo ?? here.facts?.base ?? null;
        const clear = base === null && verdict(here, 'cloud') === 'ok';
        say(
          y + high / 2 - 2,
          base !== null ? heightText(base, spot) : clear ? '' : '?',
          'cloud',
          clear ? { icon: 'check' } : {}
        );
        end(high);
      }
      {
        /* rain and storms */
        const high = 22;
        const wet = looks.map(({ facts }) => {
          const sky = skyOf(facts);
          return { ...NO_BAR, sky: sky >= 2 ? sky : 0 } as const;
        });
        const rain = here.facts?.rain ?? null;
        const stormy = (known: Facts | null) => !!known && stormCheck(known).reason !== null;
        const storm = stormy(here.facts);
        out +=
          sign('rain', y, high, 'Rain and storms', verdict(here, 'rain')) +
          weather(wet, GUTTER, hour, y, y + high + 1, true);
        looks.forEach(({ facts }, i) => {
          if (stormy(facts) && wet[i]!.sky !== 3) out += shapes.bolt(at(HOURS[i]!), y + 11, 0.8, true);
          else if (!wet[i]!.sky) out += dot(HOURS[i]!);
        });
        say(
          y + high / 2,
          !storm && rain !== null && rain > 0.15 ? rain.toFixed(1) : rain === null ? '?' : '',
          'rain',
          storm ? { icon: 'storm' } : rain !== null && rain <= 0.15 ? { icon: 'check' } : {}
        );
        end(high);
      }
      if (spot.flat)
        bars(
          38,
          'shear',
          'shear',
          'How much the wind changes between 50 and 300 m. Dotted: where it gets rough on a line',
          RULES.towJump,
          ({ jump }) => (jump === null ? null : [jump, jump])
        );
      if (zone) {
        /* airspace that starts at the ground: the same all day, one tap shows it from the side */
        const high = 23;
        const name = escapeText(zone.name);
        out +=
          sign('air', y, high, name, verdict(here, 'air')) +
          `<g data-act="zone:${name}" role="button" aria-label="${name} from the side" class="tap"><rect x="${GUTTER}" y="${y + 1}" width="${w - EDGE - GUTTER}" height="${high - 2}" rx="5" fill="${zoneInk(zone)}"/>${text(GUTTER + 9, y + high / 2 + 5, name, { size: 13.5, weight: 720, color: '#fff' })}${text(w - EDGE - 9, y + high / 2 + 5, `${zoneTag(zone)}0–${format.height(zone.high)}`, { align: 'end', size: 13.5, weight: 760, color: '#fff' })}</g>`;
        end(high);
      }
      if (!spot.flat) {
        /* wind over the ridge from behind */
        const high = 22;
        const own = verdict(here, 'lee');
        out += sign('lee', y, high, 'Wind over the ridge from behind', own);
        looks.forEach((look, i) => {
          const is = verdict(look, 'lee');
          const x = at(HOURS[i]!) - hour / 2 + 1;
          out += isHot(is)
            ? `<rect x="${f(x)}" y="${y + 1}" width="${f(hour - 2)}" height="${high - 2}" rx="4" fill="${verdictFill(is)}"/>`
            : is === 'unknown'
              ? `<rect x="${f(x + 1.5)}" y="${y + 3}" width="${f(hour - 5)}" height="${high - 6}" rx="4" fill="none" stroke="var(--wm-ink-soft)" stroke-width="1.500" stroke-dasharray="3 3"/>`
              : dot(HOURS[i]!);
        });
        say(
          y + high / 2,
          isHot(own) ? format.wind(here.facts?.aloft?.speed ?? 0) : own === 'ok' ? '' : '?',
          'lee',
          own === 'ok' ? { icon: 'check' } : {}
        );
        end(high);
        if (field)
          bars(
            38,
            'flag',
            'land',
            `Wind at the landing, ${escapeText(field.name)}. Dotted: your limit`,
            limits.land,
            (_, i) => {
              const wind = landingWind(spot, day * 24 + HOURS[i]!);
              return wind ? [wind.speed, wind.speed] : null;
            }
          );
        else if (landBlank) {
          out +=
            sign('flag', y, 38, 'Wind at the landing') + blankAt('landing-blank', GUTTER, y + 3, w - EDGE - GUTTER, 32);
          end(38);
        }
      }
      {
        /* climb, as the same hill of lift as in the sky */
        const high = h - y - 5;
        const id = `climb-${spot.id.replace(/\W/g, '')}`;
        const climbs = looks.map(({ facts }) => facts?.climb ?? 0);
        const points = climbs.map(
          (climb, i) => [at(HOURS[i]!), y + high - (climb < 0.2 ? 0 : clamp(climb / STRONGEST)) * high] as const
        );
        const low = (v: number) => Math.min(y + high, v);
        out += sign('lift', y, high, 'Climb rate. Dotted: your limit', verdict(here, 'lift'));
        let line = '';
        for (let k = 0; k < points.length - 1; k++) {
          const a = points[k - 1] ?? points[k]!;
          const b = points[k]!;
          const c = points[k + 1]!;
          const e = points[k + 2] ?? c;
          line += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(low(b[1] + (c[1] - a[1]) / 6))} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(low(c[1] - (e[1] - b[1]) / 6))} ${f(c[0])} ${f(c[1])}`;
        }
        const stops = climbs
          .map(
            (climb, i) => `<stop offset="${((i + 0.5) / HOURS.length).toFixed(3)}" stop-color="${liftTone(climb)}"/>`
          )
          .join('');
        out += `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${GUTTER}" x2="${w - EDGE}" y1="0" y2="0">${stops}</linearGradient></defs><path d="M${f(points[0]![0])} ${f(points[0]![1])}${line}V${f(y + high)}H${f(points[0]![0])}Z" fill="url(#${id})"/>`;
        if (limits.climb < STRONGEST) out += limitLine(y + high - (limits.climb / STRONGEST) * high, w);
        const climb = here.facts?.climb;
        say(y + high / 2, climb == null ? '?' : climb < 0.2 ? '0' : format.climb(climb), 'lift');
        out += rule(y + high + 2.5, w);
      }
      return out;
    },
    ''
  ).replace(/<\/svg>$/, () => `${numbers}</svg>`);
}
