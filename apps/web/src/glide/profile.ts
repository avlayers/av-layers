/** The glide from the side: the real ground, the line you fly, what is left at the end, where it gets tight. And the slope: what the goal asks for against what the wing makes. */
import { clamp, f } from '@av/sky/math';
import { shapes, sock } from '@av/sky';
import { light } from '@av/tokens';
import type { Airspace } from '@av/feed';
import { bearing, inRing, step, type Glide, type Relief } from '@av/pilot';
import { markSvg } from '@av/ui';
import { look, U } from '../core/world.ts';
import { isDark, S } from '../core/state.ts';
import { wing } from '../paint/hills.ts';
import { zoneInk, zoneTag } from '../paint/picture.ts';
import { INK, PAPER, skyGradient, SOFT, text } from '../paint/text.ts';
import { lineTone, type Start } from './model.ts';

const LEFT = 40;
const RIGHT = 62;
const PLAN = light.plan;
const TONE = { ok: light.ok, care: light.care, no: light.no } as const;
const plain = (metres: number): string => U().height(metres).replace(',', '');
export const signed = (metres: number): string => `${metres < 0 ? '−' : '+'}${plain(Math.abs(metres))}`;

export interface Along {
  readonly metres: number;
  readonly at: readonly [number, number];
}
/** Airspace along a line flown from the side: a band wherever the line runs through its ring, at its true heights. */
export function airAlong(
  steps: readonly Along[],
  zones: readonly Airspace[],
  x: (metres: number) => number,
  y: (z: number) => number,
  h: number
): string {
  let out = '';
  for (const zone of zones) {
    if (zone.kind === 'notice') continue;
    let from: number | null = null;
    const close = (to: number) => {
      if (from === null) return;
      const a = Math.min(x(from), x(to));
      const b = Math.max(x(from), x(to));
      const top = Math.max(0, y(zone.high));
      const low = Math.min(h, y(zone.low));
      const ink = zoneInk(zone);
      from = null;
      if (low - top < 3 || b - a < 3) return;
      out += `<rect x="${f(a)}" y="${f(top)}" width="${f(b - a)}" height="${f(low - top)}" fill="${ink}" fill-opacity=".12" stroke="${ink}" stroke-width="1.400"${shapes.ZONES[zone.kind].dash ? ` stroke-dasharray="${shapes.ZONES[zone.kind].dash}"` : ''}/>`;
      if (b - a > 34 && low - top > 17)
        out += text((a + b) / 2, low - 5, `${zoneTag(zone)}${plain(zone.low)}`, {
          align: 'middle',
          size: 12,
          weight: 740,
          color: isDark() ? INK : ink
        });
    };
    let last = 0;
    for (const { metres, at } of steps) {
      const inside = zone.rings.some(ring => inRing(at, ring));
      if (inside && from === null) from = metres;
      else if (!inside) close(metres);
      last = metres;
    }
    close(last);
  }
  return out;
}

export function glideProfile(
  line: Glide,
  start: Start,
  relief: Relief,
  zones: readonly Airspace[],
  w: number,
  h: number
): string {
  const { steps } = line;
  const first = steps[0]!;
  const end = steps.at(-1)!;
  const k = (w - LEFT - RIGHT) / (line.metres || 1);
  const x = (metres: number) => w - RIGHT - metres * k;
  const bad = !line.ok && line.hit;
  /* the ground goes on behind the start and beyond the goal */
  const back = bearing(steps[1]!.at, first.at);
  const on = bearing(steps.at(-2)!.at, end.at);
  const known = (at: readonly [number, number], or: number) => relief.at(...at) ?? or;
  const behind = Array.from(
    { length: 9 },
    (_, i) => [w - RIGHT + (i / 8) * RIGHT, known(step(first.at, back, ((i / 8) * RIGHT) / k), first.ground)] as const
  );
  const ahead = Array.from(
    { length: 5 },
    (_, i) => [LEFT - ((i + 1) / 5) * LEFT, known(step(end.at, on, (((i + 1) / 5) * LEFT) / k), end.ground)] as const
  );
  const hi =
    Math.max(...steps.map(one => Math.max(one.z, one.ground)), ...behind.map(([, z]) => z)) +
    Math.max(60, first.z - end.ground) * 0.16 +
    40;
  const lo = Math.min(...steps.map(one => one.ground), ...ahead.map(([, z]) => z)) - (hi - end.ground) * 0.07;
  const y = (z: number) => h - 6 - ((z - lo) / (hi - lo)) * (h - 16);
  const ground = [
    ...[...ahead].reverse(),
    ...[...steps].reverse().map(one => [x(one.metres), one.ground] as const),
    ...behind.slice(1)
  ]
    .map(([a, z], i) => `${i ? 'L' : 'M'}${f(a)} ${f(y(z))}`)
    .join('');
  /* a slope that rises before the wing does ends the glide where it starts */
  const inAir = steps.filter(one => one.z > one.ground - 5 && (!line.hit || one.metres <= line.hit.metres));
  const air = inAir.length ? inAir : [first];
  const flown = air.map((one, i) => `${i ? 'L' : 'M'}${f(x(one.metres))} ${f(y(one.z))}`).join('');
  const last = air.at(-1) ?? first;
  const tone = lineTone(line);
  const y0 = y(first.z);
  const format = U();
  const own = start.spot && look(start.spot, S.t).facts;
  const tag = (a: number, b: number, words: string, is?: keyof typeof TONE) => {
    const wide = words.length * 9.8 + 12;
    return `<rect x="${f(a - wide / 2)}" y="${f(b - 15)}" width="${f(wide)}" height="21" rx="${is === 'no' ? 3 : 7}" fill="${is ? TONE[is] : PAPER}"/>${text(a, b, words, { align: 'middle', size: 16, weight: 780, color: is === 'care' ? light.ink : is ? '#fff' : INK })}`;
  };

  const sky = `glide-sky-${Math.round(w)}-${Math.round(h)}`;
  let out = `<defs>${skyGradient(sky)}</defs><rect width="${w}" height="${h}" fill="url(#${sky})"/>`;
  if (own?.air.heap && (own.storm ?? 0) < 2 && !own.deck)
    out += shapes.cloud(w * 0.12, 26, 31, 13, { seed: 2 }) + shapes.cloud(w * 0.3, 19, 21, 9, { seed: 5 });
  out += airAlong(steps, zones, x, y, h);
  /* what the straight line to the goal asks for */
  out += `<path d="M${f(x(0))} ${f(y0)}L${f(x(line.metres))} ${f(y(end.ground + S.glide.spare))}" stroke="${INK}" stroke-width="1.700" stroke-dasharray="1.500 5" stroke-linecap="round" stroke-opacity=".75"/>`;
  out += `<path d="${flown}L${f(x(last.metres))} ${f(y(last.ground))}${steps
    .filter(one => one.metres <= last.metres)
    .reverse()
    .map(one => `L${f(x(one.metres))} ${f(y(one.ground))}`)
    .join(
      ''
    )}Z" fill="${PLAN}" fill-opacity=".13"/><path d="${ground}L${w} ${h}L0 ${h}Z" fill="var(--wm-ground)"/><path d="${ground}" fill="none" stroke="#2f4a40" stroke-width="1.400" stroke-opacity=".55" stroke-linejoin="round"/>`;
  if (own?.wind)
    out += `<path d="M${w - RIGHT} ${f(y(first.ground))}v-24" stroke="${INK}" stroke-width="2.500" stroke-linecap="round"/>${sock(w - RIGHT, y(first.ground) - 22.5, own.wind.speed, 1, 0.85)}`;
  out += `<path d="${flown}" stroke="#fff" stroke-width="6.500" fill="none" stroke-linecap="round" stroke-opacity=".9"/><path d="${flown}" stroke="${PLAN}" stroke-width="3.600" fill="none" stroke-linecap="round"/><circle cx="${w - RIGHT}" cy="${f(y0)}" r="5" fill="#fff" stroke="${light.ink}" stroke-width="2.400"/>`;
  /* how high it starts: pull it up or down */
  const grip = clamp(y0, 26, h - 20);
  const arrows = `M${w - 21} ${f(grip - 6)}l6 -6 6 6M${w - 21} ${f(grip + 6)}l6 6 6 -6`;
  out += `<g data-slide="glide-start:${Math.round(Math.max(400, first.z - end.ground))}" role="slider" tabindex="0" aria-label="Height at the start" aria-valuetext="${format.altitude(first.z)}" aria-valuenow="${Math.round(S.glide.extra)}" class="grip"><rect x="${w - RIGHT + 8}" width="${RIGHT - 8}" height="${h}" fill="#fff" fill-opacity="0"/><path d="${arrows}" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-opacity=".7"/><path d="${arrows}" stroke="${light.ink}" stroke-width="2.400" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  const at = Math.floor(air.length * 0.56);
  const here = air[Math.min(air.length - 1, at)] ?? first;
  const next = air[Math.min(air.length - 1, at + 2)] ?? here;
  const tilt = clamp(
    (Math.atan2(y(next.z) - y(here.z), x(here.metres) - x(next.metres) || 1) * -180) / Math.PI,
    -24,
    8
  );
  if (!bad)
    out += `<path d="M${LEFT} ${f(y(end.ground))}v-17l-11 3.500 11 4.500" stroke="${INK}" stroke-width="2" fill="#fff" stroke-linejoin="round"/>`;
  out += `<g transform="translate(${f(x(here.metres))} ${f(y(here.z) - 4)}) rotate(${f(tilt)})">${wing(1.15)}</g>`;
  if (bad)
    out += `<g transform="translate(${f(x(bad.metres) - 11)} ${f(y(relief.at(...bad.at) ?? last.ground) - 13)})">${markSvg('no', 22)}</g>`;
  else {
    const { low } = line;
    if (low && low.height < line.arrive && low.height < 260) {
      const near = steps.find(one => one.metres >= low.metres)!;
      const a = x(low.metres);
      const foot = y(near.ground);
      out += `<path d="M${f(a)} ${f(y(near.z) + 3)}V${f(foot)}" stroke="${INK}" stroke-width="2"/>${tag(clamp(a, 96, w - 74), Math.min(foot + 22, h - 8), plain(low.height), low.height < S.glide.spare ? 'care' : undefined)}`;
    }
    const words = signed(line.arrive);
    out += `<path d="M${LEFT} ${f(y(end.z) + 3)}V${f(y(end.ground) - 18)}" stroke="${PLAN}" stroke-width="2.400" stroke-dasharray="3 3"/>${tag(Math.max(LEFT, words.length * 4.9 + 10), Math.max(20, y(end.z) - 9), words, tone)}`;
  }
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="The glide from the side: ${line.ok ? `arrives ${format.altitude(line.arrive)} above the ground` : 'too low'}">${out}</svg>`;
}

/** Flag: the glide you need. Wing: the glide you get in this wind. Flag left of the wing: you arrive. */
export function glideSlope(line: Glide, w: number): string {
  const h = 50;
  const y = 25;
  const { need, have } = line;
  const most = Math.max(
    12,
    Math.min(24, Math.ceil(Math.max(S.wing.ratio, Number.isFinite(need) ? need : 24, have) * 1.15))
  );
  const x = (v: number) => 20 + clamp(v / most) * (w - 40);
  const a = x(need);
  const b = x(have);
  const fine = line.ok && have >= need;
  const say = (v: number) => (v > 99 || !Number.isFinite(v) ? '–' : v.toFixed(1));
  const ticks = Array.from(
    { length: Math.floor(most / 2) + 1 },
    (_, i) =>
      `<path d="M${f(x(i * 2))} ${y - 4}v8" stroke="${SOFT}" stroke-width="1.400" stroke-opacity="${i % 2 ? 0.35 : 0.7}"/>`
  ).join('');
  /* the wing above the line, the flag below it, so they never cover each other */
  const over = b > w - 74 ? -1 : 1;
  const under = a > w - 74 ? -1 : 1;
  return (
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" data-hold="Flag: the glide you need. Wing: the glide you get in this wind" aria-label="You need ${say(need)} to 1, you get ${say(have)} to 1"><path d="M20 ${y}H${w - 20}" stroke="var(--wm-line)" stroke-width="5" stroke-linecap="round"/><path d="M${f(Math.min(a, b))} ${y}H${f(Math.max(a, b))}" stroke="${TONE[lineTone(line)]}" stroke-width="8" stroke-linecap="round"${fine ? '' : ' stroke-dasharray="1 10"'}/>${ticks}` +
    `<g transform="translate(${f(b)} ${y - 9})">${wing(1.05)}</g>${text(b + over * 15, y - 8, say(have), { align: over > 0 ? 'start' : 'end', size: 17, weight: 800, color: INK })}<path d="M${f(a)} ${y + 1}v19M${f(a)} ${y + 6}l10 3.500 -10 4z" stroke="${INK}" stroke-width="2" fill="${INK}" stroke-linejoin="round" stroke-linecap="round"/>${text(a + (under > 0 ? 15 : -7), y + 21, say(need), { align: under > 0 ? 'start' : 'end', size: 17, weight: 800, color: fine ? INK : 'var(--wm-no-text)' })}</svg>`
  );
}
