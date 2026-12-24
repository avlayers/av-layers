/** Behind the hill: the sky, what is high up, and the climbs that reach into it. */
import { INK } from '../../ink.ts';
import { clamp, f } from '../../math.ts';
import { cloud, ladder, lens, LINE, waves, wisps } from '../../shapes/index.ts';
import { liftInk, liftTone } from '../../tones.ts';
import { label, type Scene } from './scene.ts';

const STARS = [
  [70, 22],
  [104, 50],
  [150, 16],
  [226, 34],
  [300, 18],
  [352, 44]
] as const;
/** Colours at the top of the sky and at the horizon. */
function skyOf({ night, storm, dusk, grey }: Scene): readonly [top: string, low: string] {
  if (night) return [INK.night, INK.nightLow];
  if (storm) return [INK.stormTop, INK.stormLow];
  const top = grey ? INK.greyDay : INK.skyTop;
  if (dusk) return [top, INK.dusk];
  return [top, grey ? INK.fogLow : INK.skyLow];
}
export function backdrop(scene: Scene): string {
  const { frame, night } = scene;
  const { id, w, h } = frame;
  const [top, low] = skyOf(scene);
  const sky = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#${id})"/>`;
  const star = ([x, y]: (typeof STARS)[number]) =>
    `<circle cx="${(x * w) / 390}" cy="${y}" r="1.3" fill="${INK.white}" fill-opacity=".8"/>`;
  return night ? sky + STARS.map(star).join('') : sky;
}

/** Far ridges: how much of them is left is how far you can see. */
export function ridges({ frame: { w, h }, air, dark, grey }: Scene): string {
  const seen = 1 - clamp(air.haze * 1.3);
  if (dark || grey || seen <= 0.05) return '';
  return `<path d="M0 ${f(h * 0.62 + 12)}l${f(w * 0.09)} -13 ${f(w * 0.05)} 7 ${f(w * 0.08)} -17 ${f(w * 0.07)} 13 ${f(w * 0.09)} -9 ${f(w * 0.09)} 15 ${f(w * 0.12)} -19 ${f(w * 0.1)} 11 ${f(w * 0.1)} -14 ${f(w * 0.21)} 16V${h}H0z" fill="${INK.far}" fill-opacity="${f(0.26 * seen)}"/>`;
}
export const veil = ({ air, storm, frame: { w }, tall }: Scene): string =>
  air.veil > 0.3 && !storm ? wisps(w * 0.24, w, 5, tall ? 26 : 15, air.veil) : '';

export function wave({ air, storm, geo, launchY, frame, tall }: Scene): string {
  const [band] = air.wave;
  if (!band || storm) return '';
  const { w, marks } = frame;
  const top = Math.max(6, geo.y(Math.min(band.hi, geo.hi)));
  const foot = Math.max(top + 26, Math.min(launchY - 34, geo.y(band.lo)));
  /* a small picture keeps its room for the warning about the lee */
  const lines = marks.lee === 'no' && !tall ? '' : waves(w * 0.3, w, top, foot, clamp(band.k / 2.5));
  return lines + lens(w * 0.8, top + 16, tall ? 62 : 48);
}

export function lids({ air, storm, geo, frame: { id, w, h }, tall }: Scene): string {
  if (storm) return '';
  return air.lids
    .filter(({ lo }) => lo < geo.hi)
    .map(({ lo, hi, gain, onGround }, n) => {
      const y = clamp(geo.y(onGround ? hi : lo), 9, h - 12);
      const strength = clamp(gain / 4, 0.25, 1);
      const held = onGround ? INK.coldPool : INK.smoke;
      const below = tall ? 34 : 20;
      return `<defs><linearGradient id="${id}q${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${held}" stop-opacity="${f(0.2 + 0.3 * strength)}"/><stop offset="1" stop-color="${held}" stop-opacity="${onGround ? 0.12 : 0}"/></linearGradient><linearGradient id="${id}g${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.lidFill}" stop-opacity="0"/><stop offset="1" stop-color="${INK.lidFill}" stop-opacity="${f(0.4 + 0.4 * strength)}"/></linearGradient></defs><rect y="${f(y)}" width="${w}" height="${f(onGround ? h - y + 4 : below)}" fill="url(#${id}q${n})"/><rect y="${f(y - 12)}" width="${w}" height="12" fill="url(#${id}g${n})"/><path d="M0 ${f(y)}H${w}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.8 * strength)}"/>`;
    })
    .join('');
}

/** Where cumulus stand, in shares of the width, and how big: the first is right of launch, clear of the numbers. */
const PUFFS = [
  [0.8, 1],
  [0.61, 0.82],
  [0.965, 0.66],
  [0.7, 0.55],
  [0.9, 0.6]
] as const;
/** Paper height of the base of the cumulus, or null when the picture shows none. */
function cumulusBase({ air: { heap }, storm, geo, launchY, tall }: Scene): number | null {
  if (!heap || heap.kind === 'tower' || storm) return null;
  const y = tall ? geo.y(heap.lo) : Math.max(geo.y(heap.lo), 15);
  return y < launchY + 40 ? y : null;
}
export function cumulus(scene: Scene): string {
  const { air, geo, frame, tall, dark } = scene;
  const { heap } = air;
  const { w } = frame;
  const base = cumulusBase(scene);
  if (!heap || base === null) return '';
  const deep = clamp(base - geo.y(heap.hi), 0, tall ? 70 : base);
  const grey = heap.kind === 'spread' && heap.cover > 0.8;
  const puffs = PUFFS.slice(0, Math.round(clamp(heap.cover * 9, 1, 5))).map(([at, size], seed) =>
    cloud(w * at, base, 52 * size * (tall ? 1.25 : 1), Math.max(24 * size, deep * size), { grey, seed })
  );
  if (!heap.suck || !tall) return puffs.join('');
  const x = w * 0.8;
  return `${puffs.join('')}<path d="M${f(x - 11)} ${f(base + 19)}q8 -4 9 -14M${f(x + 11)} ${f(base + 19)}q-8 -4 -9 -14M${f(x - 7)} ${f(base + 10)}l5 -5.5 2 7M${f(x + 7)} ${f(base + 10)}l-5 -5.5 -2 7" ${LINE} stroke="${liftInk(air.lift?.climb ?? 2, dark || !!frame.night)}" stroke-width="2.4"/>`;
}
/** Height of their base, in the first free sky: clear of the wind on launch and over the ground, or else on the slope. */
export function cumulusNumber(scene: Scene): string {
  const { air, geo, launchY, low, wind, frame } = scene;
  const { heap } = air;
  const { w, h, marks } = frame;
  const base = cumulusBase(scene);
  if (!heap || base === null || frame.bare || marks.lee === 'no') return '';
  if (low.some(({ cover, lo }) => cover > 0.35 && lo < heap.lo)) return '';
  const y = base + 15;
  const beside = (x: number) =>
    wind.onto || x + 24 < geo.launchX + 8 || x - 24 > geo.launchX + 26 + wind.reach + wind.wide;
  const free = (x: number) =>
    (beside(x) || Math.abs(y - (launchY - 14)) > 24) &&
    [-20, 0, 20].every(aside => geo.ground(Math.min(w, x + aside)) > y + 5);
  const text = frame.height(heap.lo);
  const x = [0.8, 0.92, 0.7].map(share => w * share).find(free);
  if (x !== undefined) return label(scene, x, y, text, { mark: marks.cloud, anchor: 'middle', size: 14 });
  const under = Math.max(y, geo.ground(w * 0.86) + 17);
  return under < h - 5 ? label(scene, w * 0.86, under, text, { anchor: 'middle', size: 14, ink: INK.white }) : '';
}

const RUNG = { half: 7.5, rise: 6.5, step: 12 };
interface Climb {
  readonly climb: number;
  readonly height: number;
  readonly torn: boolean;
  /** Paper height it reaches, and where its number stands. */
  readonly top: number;
  readonly x: number;
  /** Closest to the edge that still clears the dial in the corner. */
  readonly edge: number;
}
function climbOf({ air: { lift }, storm, inCloud, geo, frame, tall }: Scene): Climb | null {
  if (!lift || storm || inCloud) return null;
  const top = Math.max(24, geo.y(lift.top));
  const edge = frame.sectors && !frame.bare && top < 74 ? 86 : 30;
  return {
    climb: lift.climb,
    height: lift.top,
    torn: lift.torn,
    top,
    edge,
    x: Math.max(edge, geo.launchX - (tall ? 118 : 122))
  };
}
/** Rising air: one arrow for every m/s, under the height it reaches. */
export function climbs(scene: Scene): string {
  const it = climbOf(scene);
  if (!it) return '';
  const { geo, frame } = scene;
  const room = Math.max(1, Math.floor((Math.min(geo.ground(it.x) - 8, frame.h - 30) - it.top) / RUNG.step));
  const x = Math.max(Math.min(it.edge, 70), Math.min(it.x, geo.launchX - 106));
  const rungs = Math.min(Math.max(1, Math.round(it.climb)), room);
  const tone = it.climb < 1.6 ? INK.liftWeak : liftTone(it.climb);
  return `<path d="${ladder(x, it.top + 13, rungs, RUNG, it.torn)}" ${LINE} stroke="${tone}" stroke-width="3.4"${it.torn ? ' stroke-dasharray="5 5"' : ''}/>`;
}
export function climbNumber(scene: Scene): string {
  const it = climbOf(scene);
  const { frame, geo, launchY, dark } = scene;
  if (!it || frame.bare || frame.marks.wind === 'no') return '';
  /* no room beside the wind of the launch: one line higher */
  const crowded = it.x > geo.launchX - 112 && Math.abs(it.top - 3 - (launchY - 14)) < 21;
  return label(scene, it.x, Math.max(14, crowded ? launchY - 36 : it.top - 3), frame.height(it.height), {
    mark: frame.marks.lift,
    anchor: 'middle',
    size: 14,
    ink: liftInk(it.climb, dark || !!frame.night)
  });
}
