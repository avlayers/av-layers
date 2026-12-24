/**
 * Flat ground: a tow strip, a landing field, any spot in a valley. There is no slope to show, so the picture is the
 * first few hundred metres of air, with the wind at each height on the way up.
 */
import type { Place } from './hour.ts';
import { solarPosition } from '@av/solar';
import { INK } from './ink.ts';
import { clamp, f } from './math.ts';
import { liftInk, liftTone } from './tones.ts';
import { sock, type NowFrame } from './paint-now.ts';
import { jump, windAt, type Air } from './read.ts';
import { RULES } from './rules.ts';
import { arrow, bolt, cloud, fall, flake, fog, layer, rooms, smoke } from './shapes.ts';

interface FieldFrame extends NowFrame {
  /** Heights above the ground that get a number. */
  readonly rungs?: readonly number[];
  /** The number of a rung: metres above the ground, where `height` takes metres above the sea. */
  readonly rung?: (metres: number) => string;
  /** Draw the winch, the line and the wing going up. */
  readonly tow?: boolean;
  /** The wing that is drawn, from the host's own set. */
  readonly wing?: string;
}

export function paintField(air: Air, place: Place, F: FieldFrame): string {
  const { w: W, h: H, id } = F;
  const h = air.hour;
  const g0 = place.launch;
  const foot = H - (H > 200 ? 26 : 11);
  const roof = H > 200 ? 1200 : 560;
  const y = (agl: number) => foot - 2 - Math.pow(clamp(agl / roof, 0, 1.4), 0.82) * (foot - 14);
  const rungs = F.rungs ?? (H > 200 ? [1000, 700, 500, 300, 150, 50] : [500, 300, 150, 50]);
  const light = solarPosition(place.lat, place.lon, h.at).elevationDeg;
  const night = light < -5;
  const storm = (air.storm ?? 0) >= 2;
  const dark = night || storm;
  const ink = dark ? INK.white : INK.ink;
  const halo = dark ? INK.nightLow : INK.skyLow;
  const own = windAt(h, g0 + 50);
  const text = (
    x: number,
    py: number,
    t: string,
    o: { size?: number; anchor?: string; weight?: number; col?: string; plain?: boolean } = {}
  ) =>
    `<text x="${f(x)}" y="${f(py)}" font-size="${o.size ?? 14}" font-weight="${o.weight ?? 680}" fill="${o.col ?? ink}" text-anchor="${o.anchor ?? 'start'}" letter-spacing="-.2"${o.plain ? '' : ` stroke="${halo}" stroke-width="3.5" stroke-opacity=".7" paint-order="stroke" stroke-linejoin="round"`}>${t}</text>`;
  let g = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${night ? INK.night : storm ? INK.stormTop : INK.skyTop}"/><stop offset="1" stop-color="${night ? INK.nightLow : storm ? INK.stormLow : INK.skyLow}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`;
  if (!dark)
    g += `<path d="M0 ${foot}V${f(foot - 9)}c30-9 60-3 92-10s58-1 88 3 60-10 94-6 70-4 ${W - 274} 2V${foot}z" fill="${INK.hill}" fill-opacity=".24"/>`;
  for (const [n, l] of air.lids.entries()) {
    const at = (l.onGround ? l.hi : l.lo) - g0;
    if (at > roof || at < 20) continue;
    const py = y(at);
    const k = clamp(l.gain / 4, 0.25, 1);
    g += `<defs><linearGradient id="${id}q${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${l.onGround ? INK.coldPool : INK.smoke}" stop-opacity="${f(0.2 + 0.3 * k)}"/><stop offset="1" stop-color="${INK.coldPool}" stop-opacity="${l.onGround ? 0.14 : 0}"/></linearGradient></defs><rect y="${f(py)}" width="${W}" height="${f(l.onGround ? foot - py : 24)}" fill="url(#${id}q${n})"/><path d="M0 ${f(py)}H${W}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.8 * k)}"/>`;
  }
  const low = air.decks.find(d => d.level === 'low' && d.cover > 0.3);
  const clear = !low && !storm && air.heap;
  if (low && low.lo - g0 < 2500) {
    const b = Math.max(16, y(low.lo - g0));
    g +=
      layer(
        [
          [-8, -9],
          [W + 8, -9]
        ],
        [
          [-8, b],
          [W + 8, b]
        ],
        { id: `${id}d`, bump: 30, dark: 0.5 }
      ) + text(W * 0.2, b - 6, F.height(low.lo), { anchor: 'middle', weight: 740, col: INK.white, plain: true });
  }
  if (clear)
    g +=
      cloud(W * 0.24, 25, 42, 19, { seed: 1 }) +
      cloud(W * 0.6, 17, 30, 13, { seed: 2 }) +
      (F.bare ? '' : text(W * 0.24, 40, F.height(clear.lo), { anchor: 'middle', weight: 740 }));
  g += rooms(place.airspace, z => y(z - g0), W, g0, g0 + roof);
  for (const a of rungs)
    g +=
      `<path d="M44 ${f(y(a))}H${W - 70}" stroke="${ink}" stroke-opacity=".2" stroke-width="1.3" stroke-dasharray="1 5" stroke-linecap="round"/>` +
      (F.bare
        ? ''
        : text(12, y(a) + 5, (F.rung ?? F.height)(a), {
            size: 13.5,
            weight: 660,
            col: dark ? INK.white : INK.inkSoft
          }));
  const wx = W * 0.74;
  const px = W * 0.43;
  const py = y(Math.min(470, roof * 0.84));
  g += `${F.tow ? `<path d="M${f(wx)} ${foot - 6}Q${f(W * 0.57)} ${f(foot - 14)} ${f(px + 1)} ${f(py + 11)}" fill="none" stroke="${ink}" stroke-width="1.7"/>` : ''}<path d="M0 ${foot}c60-4 130 3 200 1s130-3 ${W - 200} 0V${H}H0z" fill="${INK.hill}" stroke="${INK.hillEdge}" stroke-width="1.3" stroke-opacity=".55"/>`;
  if (F.tow)
    g += `<g transform="translate(${f(wx)} ${foot})"><path d="M-3 -9h20v8h-20zM17 -6h7l3 3v2H17z" fill="${INK.front}" stroke="${INK.white}" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" r="3" fill="${INK.deep}" stroke="${INK.white}"/><circle cx="20" r="3" fill="${INK.deep}" stroke="${INK.white}"/><circle cx="1" cy="-9" r="4.5" fill="${INK.white}" stroke="${INK.deep}" stroke-width="2"/></g>${F.wing ? `<g transform="translate(${f(px)} ${f(py + 2)})">${F.wing}</g>` : ''}`;
  else if (!dark && air.fog === null)
    g += smoke(
      W * 0.56,
      foot + 1,
      air.lids.some(l => l.onGround) ? y(Math.max(...air.lids.filter(l => l.onGround).map(l => l.hi)) - g0) : null,
      own && Math.sin(own.from / 57.3) > 0 ? -(own.speed / 6) : (own?.speed ?? 0) / 6
    );
  if (air.lift && !storm) {
    const n = clamp(Math.round(air.lift.climb), 1, 7);
    const x = F.tow ? W * 0.62 : W * 0.4;
    const top = 30;
    let d = '';
    for (let i = 0; i < n && top + i * 11 < foot - 16; i++) d += `M${f(x - 7)} ${f(top + i * 11)}l7 -6 7 6`;
    g +=
      `<path d="${d}" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke="${air.lift.climb < 1.6 ? INK.liftWeak : liftTone(air.lift.climb)}" stroke-width="3.2"/>` +
      (F.bare
        ? ''
        : text(x, 18, F.height(air.lift.top), {
            anchor: 'middle',
            weight: 740,
            col: liftInk(air.lift.climb, dark || !!F.night)
          }));
  }
  if (own)
    g += `<path d="M76 ${foot}v-30" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/>${sock(76, foot - 28, own.speed, Math.sin(own.from / 57.3) > 0 ? -1 : 1, 0.95)}`;
  if (air.fog !== null) {
    const t = y(air.fog - g0);
    g += fog(
      [
        [-6, t],
        [W / 2, t + 1],
        [W + 6, t]
      ],
      H + 2,
      `${id}f`
    );
  }
  if (storm)
    g += `<path d="M-6 -6H${W + 6}V22c-16 14-34 12-48 3-14 16-44 15-58 0-18 18-52 16-66-1-16 20-56 22-72 2-18 17-50 15-62-2-16 12-40 12-52 0-14 9-26 8-38 3z" fill="${INK.tower}"/>${bolt(W * 0.32, 48, 3)}`;
  if (air.wet || storm)
    g += fall(8, W + 10, 28, foot, {
      kind: air.wet?.kind ?? 'rain',
      rate: air.wet?.rate ?? 3,
      melt: air.wet?.melts ? y(air.wet.melts - g0) : null,
      light: storm,
      gap: 15
    });
  if (air.freeze !== null && air.freeze - g0 < roof)
    g +=
      air.freeze <= g0 + 60
        ? flake(W * 0.5, 14, 6.5, dark ? INK.iceNight : INK.ice)
        : `<path d="M44 ${f(y(air.freeze - g0))}H${W - 74}" stroke="${INK.ice}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>${flake(52, y(air.freeze - g0), 6)}`;
  if ((jump(h, g0) ?? 0) > RULES.towJump)
    g += `<path d="M${W - 74} ${f(y(300))}V${f(y(50))}" stroke="${INK.careFill}" stroke-width="6" stroke-linecap="round"/>`;
  if (!F.bare)
    for (const a of rungs) {
      const v = windAt(h, g0 + a);
      const py2 = y(a);
      if (!v) {
        g += text(W - 34, py2 + 5, '?', { anchor: 'middle' });
        continue;
      }
      const no = v.speed > F.limits.gust;
      const care = v.speed > F.limits.wind;
      const col = no ? INK.white : care ? INK.deep : INK.ink;
      g += `<rect x="${W - 59}" y="${f(py2 - 10.5)}" width="49" height="21" rx="10.5" fill="${no ? INK.no : care ? INK.careFill : INK.paper}" fill-opacity="${care ? 1 : 0.94}"/>${arrow(W - 46, py2, v, col, 0.95)}${text(W - 19, py2 + 5.3, F.speed(v.speed), { anchor: 'end', size: 15, weight: 780, col, plain: true })}`;
    }
  return g;
}
