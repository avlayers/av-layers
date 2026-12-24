/** Twelve small scenes for the picker, each drawn from the hour on the bar, with the number of its layer in the corner. And eight stickers for what lies on top. */
import { clamp, f, mix } from '@av/sky/math';
import { liftTone, RULES, shapes, sock, streamer } from '@av/sky';
import { light } from '@av/tokens';
import type { Spot } from '@av/pilot';
import { heightText, U, type Look } from '../core/world.ts';
import { S, type LayerId } from '../core/state.ts';
import { wing } from '../paint/hills.ts';
import { markSvg } from '@av/ui';

const GROUND = 'var(--wm-ground)';
const DEEP = light.ink;
const LIFT = '#d64654';
const SINK = '#8a5a34';
const MEETING = '#c0427f';
const QUIET = '#8796a9';
const HILL = `<path d="M0 44V33C7 32 11 24 18 19c5-3.500 9-2 14 2 6 5 9 9 15 10.500 5 1.200 9 1 13 .5V44z" fill="${GROUND}"/>`;
type Scene = (look: Look, spot: Spot) => readonly [art: string, number: string];
/** A line with a white edge, so it stands out from any ground. */
const cut = (d: string, color: string, width: number, fade = 1): string => {
  const line = `d="${d}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  return `<path ${line} stroke="#fff" stroke-width="${f(width + 2.4)}" stroke-opacity="${0.75 * fade}"/><path ${line} stroke="${color}" stroke-width="${f(width)}" stroke-opacity="${fade}"/>`;
};
const star = (x: number, y: number, r: number, on: boolean): string => {
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const q = i % 2 ? r * 0.44 : r;
    return `${f(x + Math.cos(a) * q)} ${f(y + Math.sin(a) * q)}`;
  });
  return `<path d="M${points.join('L')}Z" fill="${on ? '#ffd54a' : '#fff'}" fill-opacity="${on ? 1 : 0.55}" stroke="${on ? DEEP : '#9fb2c6'}" stroke-width="1" stroke-linejoin="round"/>`;
};
const over = (now: number, limit: number): string =>
  now > limit * RULES.farOver ? light.no : now > limit ? '#c77700' : DEEP;
/** Lift, height and wind in one: 0 to 4 stars. */
export function starsOf({ call, facts }: Look, spot: Spot): number {
  if (!facts || facts.dark || (facts.storm ?? 0) >= 2) return 0;
  const lift = Math.min(1, (facts.climb ?? 0) / 3.3);
  const room = clamp(((facts.top ?? spot.alt) - spot.alt) / 1900);
  return clamp(
    Math.round(
      (lift * 0.55 + room * 0.45) * 4.5 -
        ((facts.aloft?.speed ?? 0) > 8.9 ? 1.6 : 0) -
        ((facts.rain ?? 0) > 0.3 ? 2 : 0) -
        (call.verdict === 'no' ? 0.4 : 0)
    ),
    0,
    4
  );
}
const none = '–';

const SCENES: Readonly<Record<string, Scene>> = {
  call: () => [
    '<rect width="60" height="44" fill="#e6ebdf"/><path d="M-2 31C9 26 14 34 26 27s16-15 36-13M-2 38c12-4 19 0 31-6s17-12 33-11M-2 23c9-4 13 1 21-4S31 6 44 5" fill="none" stroke="#9db3a2" stroke-width="1.500"/><path d="M8 -2c3 13 15 14 17 26s-6 14-3 22" fill="none" stroke="#fff" stroke-width="4"/><path d="M8 -2c3 13 15 14 17 26s-6 14-3 22" fill="none" stroke="#c3bdb2" stroke-width="1"/>',
    ''
  ],
  climb: ({ facts }) => {
    const climb = facts?.climb ?? 0;
    const n = climb < RULES.climbMin ? 0 : clamp(Math.round(climb), 1, 4);
    return [
      HILL +
        [0, 1, 2, 3]
          .map(i =>
            cut(
              `M20 ${f(32 - i * 7.2)}l10 -7.500 10 7.500`,
              i < n ? liftTone(climb + 0.8) : QUIET,
              i < n ? 4 : 1.4,
              i < n ? 1 : 0.28
            )
          )
          .join(''),
      facts?.climb == null ? '' : n ? U().climb(climb) : '0'
    ];
  },
  top: ({ facts }, spot) => {
    const share =
      facts && facts.top !== null && (facts.climb ?? 0) >= RULES.climbMin
        ? clamp((facts.top - spot.alt + 500) / 2300)
        : 0;
    const y = 34 - share * 25;
    return [
      (share
        ? `<path d="M6 40C14 ${f(y + 12)} 19 ${f(y)} 30 ${f(y)}S46 ${f(y + 12)} 54 40z" fill="${liftTone(facts!.climb!)}"/>`
        : '') +
        HILL +
        `<g transform="translate(30 ${f(Math.max(11, y - 1))})">${wing(1.05, share ? light.time : '#c9d3dd')}</g>`,
      share ? heightText(facts!.top!, spot) : none
    ];
  },
  base: ({ facts }, spot) => {
    const base = facts ? (facts.deck?.lo ?? facts.base) : null;
    const y = base === null ? 20 : mix(27, 15, clamp((base - spot.alt + 200) / 1500));
    return [
      HILL +
        (base === null ? '' : shapes.cloud(34, y, 38, 15, { seed: 3 })) +
        `<path d="M4 ${f(y + 1.5)}h52" stroke="${DEEP}" stroke-width="1.500" stroke-dasharray="2 3" stroke-linecap="round" stroke-opacity="${base === null ? 0.3 : 1}"/>`,
      base === null ? none : heightText(base, spot)
    ];
  },
  stars: (look, spot) => {
    const n = starsOf(look, spot);
    return [HILL + [0, 1, 2, 3].map(i => star(9.5 + i * 13.6, 11.5, 6.6, i < n)).join(''), ''];
  },
  ridge: ({ facts }) => {
    const k = clamp((facts?.wind?.speed ?? 0) / 7.2);
    return [
      `<path d="M0 44V39C12 37 20 27 30 15c4-5 8-4 12 1 7 9 11 14 18 16V44z" fill="${GROUND}"/>` +
        cut('M2 31C14 29 19 19 27 8.500M18.500 9.500L28 7l1.500 9.500', LIFT, 1.8 + 2.2 * k, 0.35 + 0.65 * k),
      ''
    ];
  },
  vertical: ({ facts }) => [
    HILL +
      cut('M20 27V7M13.500 13L20 6.500l6.500 6.500', LIFT, 3.8, (facts?.climb ?? 0) < RULES.climbMin ? 0.35 : 1) +
      cut('M41 6V25M34.500 19l6.500 6.500 6.500-6.500', SINK, 3.8),
    ''
  ],
  speed: ({ facts }) => {
    const speed = facts?.aloft?.speed ?? 0;
    const color = over(speed, S.limits.wind);
    const long = 14 + 26 * clamp(speed / 12.5);
    return [
      HILL +
        [9, 17, 25]
          .map((y, i) =>
            cut(`M${f(6 + i * 4)} ${y}q${f(long * 0.3)} -3 ${f(long * 0.55)} 0t${f(long * 0.45)} -.500`, color, 2.4)
          )
          .join(''),
      facts?.aloft ? U().wind(speed) : '?'
    ];
  },
  gust: ({ facts }) => [
    HILL +
      `<path d="M17 31v-25" stroke="${DEEP}" stroke-width="2.400" stroke-linecap="round"/>${sock(17, 8, facts?.gust ?? facts?.wind?.speed ?? 0, 1, 1.15)}`,
    facts?.gust == null ? '?' : U().wind(facts.gust)
  ],
  cape: ({ facts }) => {
    const cape = facts?.hour.cape ?? null;
    const k = clamp((cape ?? 0) / 1500);
    return [
      shapes.cloud(30, 23, 42, 19, { grey: k > 0.3, seed: 4 }) +
        HILL +
        `<g opacity="${f(0.35 + 0.65 * clamp(k * 2))}">${shapes.bolt(30, 28, 1.5)}</g>`,
      cape === null ? '?' : String(Math.round(cape / 10) * 10)
    ];
  },
  cover: ({ facts }) => {
    const all = facts?.hour.cover.all ?? null;
    const n = Math.max(1, Math.round((all ?? 0) * 5));
    const grey = (facts?.deck?.cover ?? 0) > 0.5;
    return [
      `<circle cx="46" cy="11" r="6" fill="#ffd54a" stroke="#fff" stroke-width="1.500"/>${HILL}${(
        [
          [16, 19, 26],
          [40, 22, 28],
          [27, 14, 23],
          [52, 15, 22],
          [6, 13, 22]
        ] as const
      )
        .slice(0, all ? n : 0)
        .map(([x, y, w], i) => shapes.cloud(x, y, w, w * 0.4, { grey, seed: i }))
        .join('')}`,
      all === null ? '?' : `${Math.round(all * 10) * 10}%`
    ];
  },
  sight: ({ facts }) => {
    const sight = facts?.hour.sight ?? null;
    const k = clamp((sight ?? 25_000) / 55_000);
    const [a, b, c] = [0.18 + 0.16 * k, 0.3 + 0.34 * k, 0.6 + 0.4 * k].map(v => v.toFixed(2));
    return [
      `<circle cx="14" cy="11" r="5.500" fill="#ffd54a" fill-opacity="${f(0.35 + 0.65 * k)}"/><path d="M0 26l9-7 8 4 11-11 10 9 8-5 14 9v19H0z" fill="${GROUND}" fill-opacity="${a}"/><path d="M0 33l12-7 9 4 13-9 11 8 15-3v18H0z" fill="${GROUND}" fill-opacity="${b}"/><path d="M0 40l14-6 12 4 14-6 20 7v5H0z" fill="${GROUND}" fill-opacity="${c}"/>`,
      sight === null ? '?' : U().sight(sight)
    ];
  }
};
const skyColors = ({ facts }: Look): readonly [string, string] => {
  const hour = facts?.hour.hour ?? 12;
  return (facts?.storm ?? 0) >= 2
    ? ['#5e6d7f', '#a9b6c4']
    : hour < 7
      ? ['#f6cfa8', '#f8e9d8']
      : hour > 19
        ? ['#8fa0c4', '#f0c7a6']
        : ['var(--wm-sky-top)', 'var(--wm-sky-low)'];
};
export function sceneSvg(id: LayerId, look: Look, spot: Spot): string {
  const [art, number] = SCENES[id]!(look, spot);
  const [top, low] = skyColors(look);
  return `<svg viewBox="0 0 60 44" width="100%" height="100%" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><defs><linearGradient id="scene-${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs><rect width="60" height="44" fill="url(#scene-${id})"/>${art}${number ? `<text x="57" y="41.500" font-size="12" font-weight="800" text-anchor="end" fill="#fff" stroke="#2f4a40" stroke-width="2.600" paint-order="stroke" stroke-linejoin="round" letter-spacing="-.3">${number}</text>` : ''}</svg>`;
}

export type OverId = 'launches' | 'live' | 'wind' | 'rain' | 'cloud' | 'airspace' | 'meeting' | 'pressure';
const plain = (color: string): string => `<rect width="48" height="48" fill="${color}"/>`;
const MEADOW = '#dde6da';
const STICKERS: Readonly<Record<OverId, (look: Look) => string>> = {
  launches: () =>
    `${plain(MEADOW)}<path d="M-2 36c13-9 22-2 52-13" stroke="#fff" stroke-width="5" fill="none"/><g transform="translate(6 7)">${markSvg('ok', 21)}</g><g transform="translate(26 21)">${markSvg('care', 18)}</g>`,
  live: () =>
    plain(MEADOW) +
    streamer(14, 33, { speed: 7.5, gust: 11.5, from: 235 }, 'live', { size: 1.15, ink: DEEP, paper: '#fff' }),
  wind: ({ facts }) =>
    `${plain(MEADOW)}<g transform="rotate(${f(facts?.wind && facts.wind.speed > 0.6 ? facts.wind.from + 90 : 90)} 24 24)"><path d="M2 14q11 -6 22 0t22 0M-2 25q12 6 26 0t24 0M4 36q10 -6 20 0t20 0" fill="none" stroke="${DEEP}" stroke-width="3" stroke-linecap="round"/></g>`,
  rain: () =>
    `${plain('#cfe0ee')}<path d="M13 9l-3 8M24 7l-3 8M35 9l-3 8M18 20l-3 8M29 20l-3 8M40 20l-3 8M12 31l-3 8M23 31l-3 8M34 31l-3 8" stroke="#2469ae" stroke-width="3" stroke-linecap="round"/>`,
  cloud: () => plain('#a9c6df') + shapes.cloud(18, 23, 26, 11, { seed: 1 }) + shapes.cloud(29, 37, 32, 14, { seed: 2 }),
  airspace: () =>
    `${plain('#e4e0f0')}<path d="M10 14l17-5 13 11-5 17-19 3-7-13z" fill="${light.airspace}" fill-opacity=".22" stroke="${light.airspace}" stroke-width="3" stroke-linejoin="round"/>`,
  meeting: () =>
    plain(MEADOW) +
    cut('M4 32C14 22 30 30 44 14', MEETING, 5) +
    cut('M14 9v9M10.500 14.500L14 18l3.500-3.500M34 42v-9M30.500 36.500L34 33l3.500 3.500', DEEP, 2.2),
  pressure: () =>
    `${plain('#e9edf1')}<path d="M-2 15C10 6 20 8 28 15s14 6 24 0M-2 28c12-9 22-7 30 0s14 6 24 0M-2 41c12-9 22-7 30 0s14 6 24 0" fill="none" stroke="#33475c" stroke-width="2.400"/>`
};
export const stickerSvg = (id: OverId, look: Look): string =>
  `<svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden="true">${STICKERS[id](look)}</svg>`;
