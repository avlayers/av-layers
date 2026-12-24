/** The whole flight from the side, on the same picture as a launch: hills, lift, clouds on their base, circles where you climb, turnpoints where they are. */
import { clamp, f } from '@av/sky/math';
import { liftTone, shapes, sock } from '@av/sky';
import { light } from '@av/tokens';
import type { Airspace } from '@av/feed';
import { distance, type Flight, type Pos, type Relief } from '@av/pilot';
import { markSvg } from '@av/ui';
import { airAlong, type Along } from '../glide/profile.ts';
import { NO_BAR, weather, wing, type Bar } from '../paint/hills.ts';
import { INK, skyGradient, text } from '../paint/text.ts';

const EDGE = 15;
const STEPS = 150;
const NO_LIFT = 0.3;
type Point = readonly [number, number];
const curve = (p: readonly Point[]): string =>
  p
    .slice(0, -1)
    .map((a, i) => {
      const before = p[i - 1] ?? a;
      const b = p[i + 1]!;
      const after = p[i + 2] ?? b;
      return `C${f(a[0] + (b[0] - before[0]) / 6)} ${f(a[1] + (b[1] - before[1]) / 6)} ${f(b[0] - (after[0] - a[0]) / 6)} ${f(b[1] - (after[1] - a[1]) / 6)} ${f(b[0])} ${f(b[1])}`;
    })
    .join('');

/** Climb where there is lift, glide in between: metres along the line and height. */
function flown({ stretches, metres }: Flight): readonly Point[] {
  const first = stretches[0]!;
  const step = metres / stretches.length;
  const out: Point[] = [[0, (first.air?.ground ?? 0) + 60]];
  let z = out[0]![1];
  let climb = true;
  for (const { air, metres: at } of stretches) {
    const ground = air?.ground ?? 0;
    const high = Math.max(ground + 150, (air?.top ?? ground) - 120);
    const low = Math.max(ground + 220, high - 900);
    if (climb || z < low) {
      out.push([at, (z = high)]);
      climb = false;
    }
    z -= step / 9;
    if (z < low) climb = true;
    out.push([at + step, Math.max(z, ground + 120)]);
  }
  out[out.length - 1] = [metres, (stretches.at(-1)!.air?.ground ?? 0) + 20];
  return out;
}

/** The ground under the line, with the turnpoints as they are. */
function groundUnder(
  points: readonly Pos[],
  relief: Relief,
  metres: number
): readonly (Along & { readonly ground: number })[] {
  const out: (Along & { readonly ground: number })[] = [];
  let before = 0;
  let height = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = distance(a, b);
    const n = Math.max(4, Math.round((STEPS * length) / metres));
    for (let j = i > 1 ? 1 : 0; j <= n; j++) {
      const at: Pos = [a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n];
      height = relief.at(...at) ?? height;
      out.push({ metres: before + (length * j) / n, at, ground: height });
    }
    before += length;
  }
  return out;
}

export function routeProfile(
  flight: Flight,
  points: readonly Pos[],
  relief: Relief,
  zones: readonly Airspace[],
  w: number,
  h = 132
): string {
  const { stretches, metres, worst } = flight;
  const n = stretches.length;
  const share = metres / n;
  const under = groundUnder(points, relief, metres);
  const first = stretches[0]!;
  const line = flown(flight);
  const hi = Math.max(3300, ...stretches.map(({ air }) => Math.min((air?.top ?? 0) + 420, 4400)));
  const lo = Math.min(...under.map(({ ground }) => ground)) - 90;
  const x = (at: number) => EDGE + (at / metres) * (w - EDGE * 2);
  const y = (z: number) => h - 5 - ((z - lo) / (hi - lo)) * (h - 10);
  const cell = (w - EDGE * 2) / n;
  const liftY = ({ air }: (typeof stretches)[number]) =>
    y(!air || (air.climb ?? 0) < NO_LIFT ? (air?.ground ?? lo) : Math.min(air.top ?? air.ground, hi - 40));
  const lift = [
    [0, liftY(first)],
    ...stretches.map(one => [x(one.metres + share / 2), liftY(one)] as const),
    [w, liftY(stretches.at(-1)!)]
  ] as readonly Point[];
  const ridge = `M0 ${f(lift[0]![1])}${curve(lift)}`;
  /* a picture to share can lie over the pane it was made from, so each has names of its own */
  const own = `${Math.round(w)}-${Math.round(h)}`;
  let out = `<defs>${skyGradient(`route-sky-${own}`)}<linearGradient id="route-lift-${own}">${stretches.map(({ air }, i) => `<stop offset="${((i + 0.5) / n).toFixed(3)}" stop-color="${liftTone(air?.climb ?? 0)}"/>`).join('')}</linearGradient></defs><rect width="${w}" height="${h}" fill="url(#route-sky-${own})"/>`;
  out +=
    `<path d="${ridge}V${h}H0Z" fill="url(#route-lift-${own})" fill-opacity=".9"/><path d="${ridge}" fill="none" stroke="#7a2638" stroke-width="1.500" stroke-opacity=".5"/>` +
    airAlong(under, zones, x, y, h);
  const wet = stretches.map(({ air }): Bar => ({
    ...NO_BAR,
    sky: (air?.storm ?? 0) >= 2 ? 3 : (air?.rain ?? 0) > 0.3 ? 2 : 0
  }));
  for (let at = 34; at < w - 20; at += 47) {
    const { air } = stretches[clamp(Math.floor((at - EDGE) / cell), 0, n - 1)]!;
    if (air?.base && air.base < hi - 60 && (air.storm ?? 0) < 2 && (air.rain ?? 0) < 0.3)
      out += shapes.cloud(at, y(air.base), 27, 12, { grey: !!air.storm, seed: at });
  }
  out += weather(wet, EDGE, cell, 0, h - 10, false);
  /* the parts that stop the flight, or ask for care */
  for (let i = 0; i < n;) {
    const { verdict } = stretches[i]!;
    let j = i;
    while (j + 1 < n && stretches[j + 1]!.verdict === verdict) j++;
    if (verdict === 'no' || verdict === 'care') {
      const a = i ? x(stretches[i]!.metres) : 0;
      const b = j < n - 1 ? x(stretches[j]!.metres + share) : w;
      const color = verdict === 'no' ? light.no : light.care;
      out += `<rect x="${f(a)}" width="${f(b - a)}" height="${h}" fill="${color}" fill-opacity="${verdict === 'no' ? 0.24 : 0.15}"/><rect x="${f(a)}" width="${f(b - a)}" height="5" fill="${color}"/>`;
    }
    i = j + 1;
  }
  out += `<path d="M-2 ${h + 2}V${f(y(under[0]!.ground))}${under.map(({ metres: at, ground }) => `L${f(x(at))} ${f(y(ground))}`).join('')}L${w + 2} ${f(y(under.at(-1)!.ground))}V${h + 2}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55" stroke-linejoin="round"/>`;
  /* the line: spirals where it climbs */
  let path = '';
  let px = 0;
  let py = 0;
  line.forEach(([at, z], i) => {
    const ax = x(at);
    const ay = y(z);
    if (!i) path = `M${f(ax)} ${f(ay)}`;
    else if (Math.abs(ax - px) < 1.5 && py - ay > 9) {
      const turns = Math.max(1, Math.round((py - ay) / 8.5));
      for (let a = 1; a <= turns * 8; a++) {
        const v = a / (turns * 8);
        const round = v * turns * 2 * Math.PI;
        path += `L${f(ax + 4.4 * Math.sin(round))} ${f(py + (ay - py) * v + 1.8 * Math.sin(round + 1.57) - 1.8)}`;
      }
    } else path += `L${f(ax)} ${f(ay)}`;
    px = ax;
    py = ay;
  });
  out += `<path d="${path}" fill="none" stroke="#fff" stroke-width="4.600" stroke-linejoin="round" stroke-linecap="round" stroke-opacity=".92"/><path d="${path}" fill="none" stroke="${light.plan}" stroke-width="2.500" stroke-linejoin="round" stroke-linecap="round"/>`;
  let at = 0;
  points.forEach((point, i) => {
    if (i) at += distance(points[i - 1]!, point);
    if (i && i < points.length - 1)
      out += `<path d="M${f(x(at))} 7V${h - 20}" stroke="#fff" stroke-width="1.600" stroke-opacity=".8" stroke-dasharray="1 4" stroke-linecap="round"/><circle cx="${f(x(at))}" cy="${h - 13}" r="9.500" fill="${light.plan}" stroke="#fff" stroke-width="2"/>${text(x(at), h - 8.5, String(i), { size: 13, weight: 800, color: '#fff', align: 'middle' })}`;
  });
  const y0 = y(under[0]!.ground);
  const y1 = y(under.at(-1)!.ground);
  out += `<path d="M${EDGE} ${f(y0)}v-22" stroke="${INK}" stroke-width="2.200" stroke-linecap="round"/>${first.wind ? sock(EDGE, y0 - 20.5, Math.hypot(...first.wind), 1, 0.74) : ''}<circle cx="${EDGE}" cy="${f(y0)}" r="4.200" fill="#fff" stroke="${light.ink}" stroke-width="2"/><path d="M${w - EDGE} ${f(y1)}v-15l-9.500 3 9.500 3.800" stroke="${INK}" stroke-width="1.900" fill="#fff" stroke-linejoin="round"/>`;
  const glide = line.findIndex(
    (point, i) => i > line.length / 2 && line[i + 1] && line[i + 1]![0] - point[0] > 100 && line[i + 1]![1] < point[1]
  );
  if (glide > 0) {
    const a = line[glide]!;
    const b = line[glide + 1]!;
    out += `<g transform="translate(${f(x((a[0] + b[0]) / 2))} ${f(y((a[1] + b[1]) / 2) - 5)}) rotate(6)">${wing(1.12)}</g>`;
  }
  if (worst && worst.verdict !== 'ok')
    out += `<g transform="translate(${f(clamp(x(worst.metres + share / 2) - 12, 4, w - 28))} 9)">${markSvg(worst.verdict, 24)}</g>`;
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="The route from the side">${out}</svg>`;
}
