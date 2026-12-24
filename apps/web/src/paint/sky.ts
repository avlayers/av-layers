/**
 * The sky over a launch at three zooms of one drawing: this hour (0), the day by height (1), the whole week (2).
 * @av/sky draws the weather. This file owns the camera, the hill that doubles as the height scale and the numbers along the line of time.
 */
import { clamp, f, mix, soft } from '@av/sky/math';
import { liftInk, nowGeo, paintDay, paintWind, RULES, shapes, sock, type Frame, type NowGeo } from '@av/sky';
import { light } from '@av/tokens';
import { REASONS, VERDICTS, type Blow, type Spot } from '@av/pilot';
import { escapeText } from '@av/ui';
import { isDark, S } from '../core/state.ts';
import { DAYS, dayOf as dayIndex, FIRST_HOUR, heldToDay, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { dayLabel, heightText, landingWind, look, U, zonesAt } from '../core/world.ts';
import { wing } from './hills.ts';
import { momentOf, windBetween, type Moment } from './moment.ts';
import { airOf, dayHeld, dayOf, hourAt, placeOf, skyLimits } from './place.ts';
import { picture, zoneInk, zoneTag } from './picture.ts';
import { EDGE, GUTTER, INK, PAPER, PICTURE_H, skyGradient, SKY_LOW, SOFT, text, TIME, timeLine } from './text.ts';

/** Room for heights on the left, for air on the right, under the lowest height. */
const FOOT = 9;
const COUNT = HOURS.length;
const { arrow, barb } = shapes;
const DEEP = light.ink;
const NO = light.no;
const CARE = light.care;

/* ---- heights: one scale for the whole week, so days can be compared ---- */
interface Scale {
  readonly lo: number;
  readonly hi: number;
  /** On flat ground the first few hundred metres matter most, so they get more room. */
  readonly flat: boolean;
}
export function scaleOf(spot: Spot): Scale {
  const place = placeOf(spot);
  const low = spot.flat
    ? spot.alt
    : Math.min(
        place.landing ?? place.front.reduce((least, [, z]) => Math.min(least, z), spot.alt - 150),
        spot.alt - 150
      );
  let top = spot.alt;
  for (let day = 0; day < DAYS; day++)
    for (const hour of [12, 14, 16]) top = Math.max(top, hourAt(spot, day * 24 + hour)?.lift.top ?? 0);
  return { lo: low, hi: Math.ceil(Math.max(spot.alt + 1250, top + 420, low + 2300) / 100) * 100, flat: spot.flat };
}
const yOf =
  ({ lo, hi, flat }: Scale, h: number) =>
  (z: number): number =>
    h - FOOT - clamp((z - lo) / (hi - lo), 0, 1.2) ** (flat ? 0.56 : 1) * (h - FOOT - 8);
/** And back: which height a place on the paper is. */
export const zOf =
  ({ lo, hi, flat }: Scale, h: number) =>
  (y: number): number =>
    lo + (hi - lo) * Math.max(0, (h - FOOT - y) / (h - FOOT - 8)) ** (flat ? 1 / 0.56 : 1);
/** Heights that get a wind mark. */
export function windHeights(spot: Spot, { lo, hi, flat }: Scale, h: number): number[] {
  if (flat) return [50, 150, 300, 500, 900, 1400].map(up => spot.alt + up);
  const metres = (hi - lo) / h;
  const every = metres * 27 > 500 ? 1000 : 500;
  const out: number[] = [];
  for (let z = Math.ceil((lo + 260) / every) * every; z < hi - 130; z += every)
    if (Math.abs(z - spot.alt) > metres * 21) out.push(z);
  return out;
}
function ticks(spot: Spot, { lo, flat }: Scale, top: number): (readonly [z: number, words: string])[] {
  const format = U();
  if (flat)
    return [100, 300, 500, 1000, 2000].map(
      up => [spot.alt + up, format.rise(up).split(' ')[0]!.replace(',', '')] as const
    );
  if (S.above)
    return [-1, 1, 2, 3].map(
      k => [spot.alt + k * 1000, `${k > 0 ? '+' : '−'}${format.axis(Math.abs(k) * 1000)}`] as const
    );
  return format.ticks(lo + 60, top).map(z => [z, format.axis(z)] as const);
}

type Over = 'care' | 'no' | null;
/** Wind beside the pilot's own limits. */
const over = (speed: number, gust = 0): Over => {
  const { wind, gust: most } = S.limits;
  return speed > wind * RULES.farOver || gust > most * RULES.farOver
    ? 'no'
    : speed > wind * RULES.over || gust > most * RULES.over
      ? 'care'
      : null;
};
function windMark(x: number, y: number, blow: Blow, color: string, halo?: string): string {
  return S.map.mark === 'arrow'
    ? arrow(x, y, blow, color, 0.92, halo)
    : barb(x, y, blow.from, U().barb(blow.speed), color, { size: 18, ...(halo ? { halo } : {}) });
}

/* ---- one day, painted once and kept while time moves over it ---- */
const painted = new Map<string, readonly [day: unknown, art: string]>();
function daySky(spot: Spot, day: number, frame: Frame, key: string | null): string {
  const air = dayOf(spot, day);
  const held = key ? painted.get(key) : undefined;
  if (held && held[0] === air) return held[1];
  const art = paintDay(air, placeOf(spot), frame);
  if (key) {
    if (painted.size > 60) painted.clear();
    painted.set(key, [air, art]);
  }
  return art;
}
const valley = (spot: Spot, day: number): readonly (number | null)[] | undefined => {
  const winds = HOURS.map(hour => landingWind(spot, day * 24 + hour));
  return winds[0] === undefined ? undefined : winds.map(wind => wind?.speed ?? null);
};

/* ---- the hill: it shrinks into the gutter and becomes the height scale ---- */
interface Morph {
  readonly geo: NowGeo;
  readonly down: number;
  readonly share: number;
  readonly out: number;
}
function ground(
  spot: Spot,
  { lo, flat }: Scale,
  y: (z: number) => number,
  h: number,
  w: number,
  morph?: Morph
): string {
  const { front, back } = placeOf(spot);
  const deep = -front[0]![0];
  const floor = y(lo);
  const points: (readonly [number, number])[] = [];
  const put = (m: number, z: number, x: number, at: number) =>
    points.push(
      morph
        ? [mix(morph.geo.x(m), x, morph.share) - morph.out, mix(morph.geo.y(z) + morph.down, at, morph.share)]
        : [x, at]
    );
  if (!flat) {
    for (const [m, z] of front) put(m, z, GUTTER + (m / deep) * GUTTER, y(z));
    back.slice(1).forEach(([m, z], i) => {
      const v = (i + 1) / (back.length - 1);
      put(m, z, GUTTER + v * 21, y(mix(spot.alt + 30 * Math.sin(v * 9), lo, soft(0.1, 1, v))));
    });
  }
  const left = morph ? mix(morph.geo.y(lo) + morph.down, floor, morph.share) : floor;
  const right = morph && points.length ? mix(points.at(-1)![1], floor, morph.share) : floor;
  return `<path d="M-2 ${h + 2}L-2 ${f(left)}${points.map(([a, b]) => `L${f(a)} ${f(b)}`).join('')}L${w + 2} ${f(right)}V${h + 2}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55" stroke-linejoin="round"/>`;
}
/** Launch dot with its sock, and the flag of the landing. */
function hillSigns(spot: Spot, scale: Scale, y: (z: number) => number, wind: Blow | null): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const { landing } = placeOf(spot);
  const speed = wind?.speed ?? 0;
  const towards = !wind || speed < 1.1 || Math.cos(((wind.from - (spot.faces ?? wind.from)) * Math.PI) / 180) >= 0;
  return (
    `<path d="M${GUTTER} ${f(at)}v-25" stroke="${INK}" stroke-width="2.400" stroke-linecap="round"/>${wind ? sock(GUTTER, at - 23.5, speed, towards ? 1 : -1, 0.86) : ''}<circle cx="${GUTTER}" cy="${f(at)}" r="4.500" fill="#fff" stroke="${DEEP}" stroke-width="2.200"/>` +
    (landing === null
      ? ''
      : `<path d="M9 ${f(y(landing) + 1)}v-15l9.500 3-9.500 3.800" stroke="${INK}" stroke-width="1.800" fill="#fff" stroke-linejoin="round"/>`)
  );
}

/** Wind by height on one side of the line of time, the wing at the top of the lift on the other. */
function ladder(
  spot: Spot,
  scale: Scale,
  y: (z: number) => number,
  h: number,
  x: number,
  side: 1 | -1,
  t: number,
  now: Moment
): string {
  const format = U();
  const rows = scale.flat
    ? windHeights(spot, scale, h)
    : [...windHeights(spot, scale, h), spot.alt].sort((a, b) => a - b);
  let out = '';
  for (const z of rows) {
    const at = y(z);
    const own = !scale.flat && z === spot.alt;
    const wind = own ? now.wind : windBetween(spot, z, t);
    if (at < 10 || at > h - 11 || !wind) continue;
    const gust = own ? now.gust : null;
    const is = over(wind.speed, gust ?? 0);
    const number = format.wind(wind.speed);
    const gusts = gust === null ? '' : format.wind(gust);
    const wide = 25 + number.length * 8.4 + (gusts ? gusts.length * 6.6 + 5 : 0);
    const x0 = side > 0 ? x + 6 : x - 6 - wide;
    const color = is === 'no' ? '#fff' : is ? DEEP : INK;
    out +=
      `<rect x="${f(x0)}" y="${f(at - 10)}" width="${f(wide)}" height="20" rx="10" fill="${is === 'no' ? NO : is ? CARE : PAPER}" fill-opacity="${is ? 1 : 0.94}"/>${arrow(x0 + 12, at, wind, color, 0.72)}` +
      text(x0 + 22, at + 5, number, { size: 14.5, weight: 780, color }) +
      (gusts ? text(x0 + 25 + number.length * 8.4, at + 4.8, gusts, { color: is ? color : SOFT }) : '');
  }
  if (now.climb >= RULES.climbMin && now.storm < 2) {
    const at = y(now.top);
    const align = side > 0 ? 'end' : 'start';
    const halo = SKY_LOW;
    out += `<g transform="translate(${f(x)} ${f(at - 5)})">${wing(1.25)}</g>${text(x - side * 17, at - 1, heightText(now.top, spot), { align, size: 15.5, weight: 800, color: liftInk(now.climb, isDark()), halo })}${text(x - side * 17, at + 14, format.climb(now.climb), { align, weight: 740, color: INK, halo })}`;
    if (now.base !== null && y(now.top) - y(now.base) > 31 && now.base < scale.hi - 60)
      out += text(x - side * 10, y(now.base) + 13, heightText(now.base, spot), {
        align,
        size: 13,
        weight: 740,
        color: INK,
        halo
      });
  }
  return out;
}

/** Airspace in the picture. The chip sits inside it, at the edge you would meet, and opens the cut through it. */
function roofs(spot: Spot, { lo, hi }: Scale, y: (z: number) => number, w: number): string {
  return zonesAt(spot.at)
    .filter(zone => zone.low < hi - 60 && zone.high > lo + 80)
    .map(zone => {
      const fromGround = zone.low <= lo + 80;
      const top = Math.max(0, y(Math.min(zone.high, hi)));
      const bottom = fromGround ? y(lo) : y(zone.low);
      const edge = fromGround ? top : bottom;
      const color = zoneInk(zone);
      const { dash } = shapes.ZONES[zone.kind];
      const name = escapeText(zone.name);
      const words = `${zoneTag(zone)}${fromGround ? '0–' : ''}${heightText(fromGround ? zone.high : zone.low, spot)}`;
      const wide = words.length * 7.4 + 14;
      const at = fromGround ? Math.min(edge + 5, bottom - 26) : edge - 25;
      return (
        `<rect x="${GUTTER}" y="${f(top)}" width="${f(w - GUTTER)}" height="${f(bottom - top)}" fill="${color}" fill-opacity=".07"/>` +
        (fromGround && zone.high >= hi
          ? ''
          : `<path d="M${GUTTER} ${f(edge + (fromGround ? 3 : -3))}H${w}" stroke="${color}" stroke-width="6" stroke-opacity=".2"/><path d="M${GUTTER} ${f(edge)}H${w}" stroke="${color}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`) +
        `<g data-act="zone:${name}" role="button" aria-label="${name}, ${fromGround ? `from the ground to ${U().altitude(zone.high)}` : `from ${U().altitude(zone.low)}`}" class="tap"><rect x="${f(w - wide - 5)}" y="${f(at)}" width="${f(wide)}" height="21" rx="6" fill="${color}"/>${text(w - 5 - wide / 2, at + 15.5, words, { align: 'middle', size: 13.5, weight: 760, color: '#fff' })}</g>`
      );
    })
    .join('');
}

const axis = (spot: Spot, scale: Scale, y: (z: number) => number, w: number, from: number, fade: number): string => {
  const launch = y(spot.alt);
  return ticks(spot, scale, scale.hi)
    .filter(([z]) => z > scale.lo + 60 && z < scale.hi - 40)
    .map(([z, words]) => {
      const at = y(z);
      return `<path d="M${from} ${f(at)}H${w}" stroke="${INK}" stroke-opacity=".12"/>${scale.flat || at - launch > 14 || launch - at > 25 ? `<g opacity="${f(fade)}">${text(GUTTER - 7, at + 4.5, words, { align: 'end', halo: SKY_LOW })}</g>` : ''}`;
    })
    .join('');
};
const launchLine = (spot: Spot, y: (z: number) => number, w: number, from: number, numbered: boolean): string => {
  const at = y(spot.alt);
  return `<path d="M${from} ${f(at)}H${w}" stroke="${INK}" stroke-width="1.700" stroke-dasharray=".5 5.500" stroke-linecap="round"/>${numbered ? text(GUTTER - 9, at - 8, S.above ? '0' : U().height(spot.alt).replace(',', ''), { align: 'end', color: INK, weight: 780, halo: SKY_LOW }) : ''}`;
};

interface SkyView {
  /** 0 this hour, 1 the day, 2 the week, and everything between. */
  readonly zoom: number;
  readonly t: number;
  readonly w: number;
  /** Heights of the picture, of the day and of the week. */
  readonly h0?: number;
  readonly h: number;
  readonly h2?: number;
  /** Days the paper is pushed sideways while a finger moves it. */
  readonly pan?: number;
  readonly id?: string;
}

export function sky(spot: Spot, view: SkyView): string {
  const { zoom: u, t, w, h0 = PICTURE_H, h: h1, h2 = h1 * 0.74, pan = 0, id: own = 'y' } = view;
  const day = dayIndex(t);
  const hour = hourOf(t);
  const whole = day * 24 + heldToDay(Math.round(hour));
  if (u <= 0.004) return picture(spot, whole, look(spot, whole), { w, h: h0 });
  const h = Math.round(u < 1 ? mix(h0, h1, u) : u > 1 ? mix(h1, h2, u - 1) : h1);
  const scale = scaleOf(spot);
  const y = yOf(scale, h);
  const id = `k${own}`;
  const week = u > 1;

  /* the camera: how wide a day is on paper and where it starts, from 15 screens wide down to a seventh of one */
  const cell = (w - GUTTER - EDGE) / COUNT;
  const dayW = cell * COUNT;
  const slot = (w - 8) / DAYS;
  const share = week ? u - 1 : u;
  const far = COUNT * w;
  const small = slot - 5;
  const wide = week ? dayW * (small / dayW) ** share : far * (dayW / far) ** share;
  const k = week ? (dayW - wide) / (dayW - small) : (far - wide) / (far - dayW);
  const first = Math.min(0, day);
  const start = mix(
    week ? GUTTER : w * 0.66 - (hour - FIRST_HOUR + 0.5) * w,
    week ? 4 + (day - first) * slot + 2.5 : GUTTER,
    k
  );
  const gap = week ? mix(26, 5, k) : 26;
  const still = (u === 1 || u === 2) && !pan;
  const xOf = (i: number) => {
    const a = start + (i - day - pan) * (wide + gap);
    return (at: number): number => a + (at - FIRST_HOUR + 0.5) * (wide / COUNT);
  };
  const { wind, gust, land } = S.limits;
  const frameOf = (x: (at: number) => number, name: string, detail: Frame['detail'], days: number): Frame => {
    const low = valley(spot, days);
    return {
      id: name,
      x,
      y,
      from: FIRST_HOUR - 0.5,
      to: LAST_HOUR + 0.5,
      lo: scale.lo,
      hi: scale.hi,
      floor: y(scale.lo),
      detail,
      limits: skyLimits(),
      ...(low ? { valley: low } : {})
    };
  };

  let days = '';
  for (let i = first; i < first + DAYS; i++) {
    const x = xOf(i);
    const a = x(FIRST_HOUR - 0.5);
    const b = x(LAST_HOUR + 0.5);
    if (b < -30 || a > w + 30) continue;
    if (i > first)
      days += `<rect x="${f(a - gap)}" width="${f(gap + 0.3)}" height="${h}" fill="#1b3049" fill-opacity="${week ? 0.86 : 1}"/>${gap > 14 ? `<circle cx="${f(a - gap / 2)}" cy="26" r="6" fill="#f3e6b3"/>` : ''}`;
    days += daySky(
      spot,
      i,
      frameOf(x, `${id}${i + 1}`, wide / dayW > 0.5 ? 2 : 0, i),
      still ? [spot.id, i, id, h, f(x(FIRST_HOUR)), wide.toFixed(1), wind, gust, land, S.model].join() : null
    );
    if (week && i >= 3)
      days += `<rect x="${f(a)}" width="${f(b - a)}" height="${h}" fill="${SKY_LOW}" fill-opacity="${(0.1 + 0.05 * (i - 3)).toFixed(2)}"/>`; /* the outlook is paler */
  }
  const clipX = week ? mix(GUTTER, 0, k) : mix(0, GUTTER - 1, soft(0.4, 1, u));
  const clipW = week ? w : w - mix(0, GUTTER - 1 + EDGE, soft(0.4, 1, u));
  let out =
    `<defs>${skyGradient(`${id}b`)}<clipPath id="${id}c"><rect x="${f(clipX)}" width="${f(clipW)}" height="${h}"/></clipPath></defs><rect width="${w}" height="${h}" fill="url(#${id}b)"/>` +
    `<g clip-path="url(#${id}c)" opacity="${(week ? 1 : soft(0.04, 0.42, u)).toFixed(2)}">${days}</g>`;

  const geo = nowGeo(placeOf(spot), airOf(spot, whole), w, h0);
  const now = momentOf(spot, t);
  out += ground(spot, scale, y, h, w, {
    geo,
    down: h - h0,
    share: week ? 1 : 1 - (1 - u) ** 1.6,
    out: week ? k * 60 : 0
  });
  if (u > 0.3)
    out += `<g opacity="${soft(0.35, 0.95, u).toFixed(2)}">${axis(spot, scale, y, w, week ? 0 : GUTTER, week ? 1 - soft(1, 1.4, u) : 1)}${scale.flat ? '' : launchLine(spot, y, w, week ? 0 : GUTTER + 2, !week)}</g>`;
  if (!week && u > 0.35) {
    const x = xOf(day);
    const at = x(hour);
    const side = hour > 13.2 ? -1 : 1;
    const marks = pan
      ? timeLine(GUTTER + (hour - FIRST_HOUR + 0.5) * cell, h)
      : paintWind(dayOf(spot, day), placeOf(spot), frameOf(x, id, 2, day), {
          hours: [7, 10, 13, 16, 19],
          heights: windHeights(spot, scale, h),
          style: S.map.mark,
          unit: U().barb,
          skip: q => Math.abs(q - hour) < 1.6 || (side > 0 ? q > hour && q - hour < 3 : q < hour && hour - q < 3)
        }) +
        timeLine(at, h) +
        ladder(spot, scale, y, h, at, side, t, now) +
        roofs(spot, scale, y, w);
    out += `<g opacity="${soft(0.4, 0.85, u).toFixed(2)}">${marks}${hillSigns(spot, scale, y, now.wind)}</g>`;
  }
  if (week) {
    let marks = '';
    for (let i = first; i < first + DAYS; i++) {
      if (!dayHeld(spot, i)) continue;
      const x = xOf(i);
      for (const z of scale.flat ? [spot.alt + 300] : [spot.alt, Math.min(scale.hi - 330, spot.alt + 1100)]) {
        const blow = windBetween(spot, z === spot.alt ? z + 30 : z, i * 24 + 13);
        const is = blow && over(blow.speed);
        if (blow) marks += windMark(x(13), y(z), blow, is === 'no' ? NO : is ? '#9a5b00' : DEEP, '#fff');
      }
      let best: { readonly hour: number; readonly top: number; readonly climb: number } | null = null;
      for (const q of HOURS) {
        const { call, facts } = look(spot, i * 24 + q);
        if (
          (call.verdict === 'ok' || call.verdict === 'care') &&
          facts?.top != null &&
          (facts.climb ?? 0) >= RULES.climbMin &&
          facts.top > (best?.top ?? 0)
        )
          best = { hour: q, top: facts.top, climb: facts.climb! };
      }
      if (best) {
        const words = heightText(best.top, spot).replace(',', '');
        const half = words.length * 3.7 + 2;
        marks += text(
          clamp(x(best.hour), x(FIRST_HOUR - 0.5) + half, x(LAST_HOUR + 0.5) - half),
          Math.max(13, y(best.top) - 7),
          words,
          { align: 'middle', size: 13, weight: 800, color: liftInk(best.climb, isDark()), halo: PAPER }
        );
      }
    }
    const x = xOf(day);
    out += `<g opacity="${soft(1.4, 2, u).toFixed(2)}">${marks}<rect x="${f(x(FIRST_HOUR - 0.5) - 1)}" y="1" width="${f(wide + 2)}" height="${h - 2}" rx="5" fill="none" stroke="${INK}" stroke-width="2.600"/></g><path d="M${f(x(hour))} 0V${h}" stroke="${TIME}" stroke-width="2"/>`;
  }
  /* while it unrolls, the picture you came from fades out in place */
  if (u < 0.5)
    out += `<svg x="0" y="${h - h0}" width="${w}" height="${h0}" opacity="${(1 - soft(0, 0.3, u)).toFixed(2)}">${picture(spot, whole, look(spot, whole), { w, h: h0, id: `o${spot.id}` }).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`;
  if (u > 0.98 && !week && !scale.flat)
    out += `<rect width="${GUTTER - 3}" height="${h}" fill="#fff" fill-opacity="0" data-act="above" data-hold="${S.above ? 'Heights above launch' : 'Heights above the sea'}" class="tap"/>`;
  const { call } = look(spot, whole);
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeText(spot.name)}, ${week ? 'the week' : dayLabel(day).long}: ${VERDICTS[call.verdict]}${call.reason ? `, ${REASONS[call.reason].name}` : ''}">${out}</svg>`;
}

/** The empty sky with its hill and height scale, for the sounding. */
export function skyBase(
  spot: Spot,
  w: number,
  h: number,
  t: number,
  id: string
): { readonly scale: Scale; readonly y: (z: number) => number; readonly sky: string; readonly hill: string } {
  const scale = scaleOf(spot);
  const y = yOf(scale, h);
  return {
    scale,
    y,
    sky: `<defs>${skyGradient(`${id}b`)}</defs><rect width="${w}" height="${h}" fill="url(#${id}b)"/>`,
    hill:
      ground(spot, scale, y, h, w) +
      axis(spot, scale, y, w, GUTTER, 1) +
      (scale.flat ? '' : launchLine(spot, y, w, GUTTER + 2, true)) +
      hillSigns(spot, scale, y, momentOf(spot, t).wind)
  };
}
