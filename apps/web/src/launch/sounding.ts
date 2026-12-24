/** Sounding: a cut through the sky at the orange line, on the same height scale as the day, with the wind beside it. Under it, how the air changes through the day. */
import { f } from '@av/sky/math';
import { airAt, liftInk, paintColumn, RULES, shapes } from '@av/sky';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { Spot } from '@av/pilot';
import { blankAt, escapeText, iconAt } from '@av/ui';
import { heightText, U } from '../core/world.ts';
import { isDark, S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { wing } from '../paint/hills.ts';
import { windBetween } from '../paint/moment.ts';
import { airOf, hourAt } from '../paint/place.ts';
import { skyBase, windHeights } from '../paint/sky.ts';
import { INK, PAPER, SKY_LOW, text } from '../paint/text.ts';
import { BAR_STRONG, chart, EDGE, GUTTER, named, nowOn, rule } from './chart.ts';

/** Room for the wind on the right. */
const WINDS = 62;
const degrees = (celsius: number): string => U().temp(celsius).replace(/[CF]$/, '');

export function sounding(spot: Spot, w: number, h: number): string {
  const air = airOf(spot, S.t);
  const { scale, y, sky, hill } = skyBase(spot, w, h, S.t, 'sounding');
  const right = w - WINDS;
  const format = U();
  const column = paintColumn(air, spot.alt, {
    id: 'sounding',
    x0: GUTTER + 4,
    x1: right,
    y,
    lo: scale.lo,
    hi: scale.hi,
    degrees
  });
  let out = sky + column.art + hill;
  if (column.bubble !== null && air.lift) {
    const at = y(Math.min(scale.hi, air.lift.top));
    const left = column.bubble > (GUTTER + right) / 2;
    out += `<g transform="translate(${f(column.bubble)} ${f(at - 6)})">${wing(1.25)}</g>${text(column.bubble + (left ? -22 : 22), at + 2, heightText(air.lift.top, spot), { size: 15.5, weight: 800, color: liftInk(air.lift.climb, isDark()), align: left ? 'end' : 'start', halo: SKY_LOW })}`;
  }
  /* no lift yet: how warm the ground has to get */
  if (column.trigger !== null)
    out +=
      iconAt('thermo', GUTTER + 12, h - 31, 17, '#fff', 2.4) +
      text(GUTTER + 32, h - 17, degrees(column.trigger), { size: 15, weight: 800, color: '#fff' }) +
      `<rect x="${GUTTER + 8}" y="${h - 36}" width="64" height="28" fill="#fff" fill-opacity="0" data-hold="Thermals reach launch when it is this warm in the valley"/>`;
  for (const z of [...windHeights(spot, scale, h), ...(scale.flat ? [] : [spot.alt])]) {
    const at = y(z);
    const wind = windBetween(spot, z === spot.alt ? z + 30 : z, S.t);
    if (at < 10 || at > h - 14 || !wind) continue;
    const is =
      wind.speed > S.limits.wind * RULES.farOver ? 'no' : wind.speed > S.limits.wind * RULES.over ? 'care' : null;
    const color = is === 'no' ? '#fff' : is ? light.ink : INK;
    out += `<rect x="${w - 56}" y="${f(at - 10)}" width="50" height="20" rx="10" fill="${is === 'no' ? light.no : is ? light.care : PAPER}" fill-opacity="${is ? 1 : 0.92}"/>${shapes.arrow(w - 43, at, wind, color, 0.8)}${text(w - 13, at + 5, format.wind(wind.speed), { align: 'end', size: 14.5, weight: 780, color })}`;
  }
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Sounding for ${escapeText(spot.name)}: temperature red, dew point blue, rising air goes straight up">${out}<rect width="${GUTTER}" height="${h}" fill="#fff" fill-opacity="0" data-hold="${S.above ? 'Heights above launch' : 'Heights above the sea'}" data-act="above" class="tap"/></svg>`;
}

/** Temperature on launch, freezing height and pressure through the day. */
export function throughTheDay(spot: Spot, w: number): string {
  const day = dayOf(S.t);
  const now = nowOn(w);
  const row = 31;
  const right = now.i < 8;
  const lines: readonly (readonly [
    icon: IconName,
    color: string,
    least: number,
    name: string,
    get: (t: number) => number | null,
    say: (v: number) => string
  ])[] = [
    [
      'thermo',
      'var(--wm-no-text)',
      7,
      'Temperature on launch',
      t => {
        const hour = hourAt(spot, t);
        return hour && (airAt(hour, spot.alt)?.temp ?? hour.temp);
      },
      degrees
    ],
    [
      'snow',
      '#2f7ec0',
      500,
      'Height where it freezes',
      t => hourAt(spot, t) && airOf(spot, t).freeze,
      z => heightText(z, spot)
    ],
    [
      'iso',
      BAR_STRONG,
      4,
      'Pressure at sea level, hPa',
      t => hourAt(spot, t)?.pressure ?? null,
      p => String(Math.round(p))
    ]
  ];
  return chart(
    w,
    row * lines.length + 5,
    `Temperature, freezing height and pressure, ${escapeText(spot.name)}`,
    (_, at) =>
      lines
        .map(([icon, color, least, name, get, say], n) => {
          const top = 3 + n * row;
          const values = HOURS.map(hour => get(day * 24 + hour));
          const known = values.filter(v => v !== null);
          const head =
            iconAt(icon, 12, top + row / 2 - 10, 20, INK) +
            named(top, row, name) +
            (n < lines.length - 1 ? rule(top + row, w) : '');
          if (!known.length) return head + blankAt(`through-${n}`, GUTTER, top + 3, w - EDGE - GUTTER, row - 6);
          const lo = Math.min(...known);
          const hi = Math.max(...known);
          const span = Math.max(hi - lo, least);
          const y = (v: number) => top + row / 2 - ((v - (lo + hi) / 2) / span) * (row - 14);
          let path = '';
          let pen = false;
          values.forEach((v, i) => {
            if (v === null) {
              pen = false;
              return;
            }
            path += `${pen ? 'L' : 'M'}${f(at(HOURS[i]!))} ${f(y(v))}`;
            pen = true;
          });
          const own = values[now.i];
          return `${head}<path d="${path}" fill="none" stroke="${color}" stroke-width="2.600" stroke-linejoin="round" stroke-linecap="round"/>${own == null ? '' : text(now.x + (right ? 9 : -9), top + row / 2 + 5, say(own), { align: right ? 'start' : 'end', size: 14, weight: 760, color: INK, halo: PAPER })}`;
        })
        .join('')
  );
}
