/** Behind the hill: the sky, cirrus, wave, inversions, cumulus and the climbs below them. */
import { clamp, f } from '../../math.ts';
import type { ThermalCloud } from '../../read/model.ts';
import { RULES as R } from '../../rules.ts';
import { cirrus, climbArrows, cloud, flat, inversion, lens, updraft, waves, type Pt } from '../../shapes/index.ts';
import { circle, gradient, path, rect } from '../../svg.ts';
import { freePlace } from './rooms.ts';
import { cloudVerdict, hidesLift, isLee, liftNumber, number, type Scene } from './scene.ts';

const STARS = [
  [0.18, 22],
  [0.27, 50],
  [0.38, 16],
  [0.58, 34],
  [0.77, 18],
  [0.9, 44]
] as const;
/** The sky of a picture. Its colours follow the light of the scene. */
export function backdrop({ frame: { id, w, h }, look: { light } }: Pick<Scene, 'frame' | 'look'>): string {
  const sky = gradient(id, [
    ['sky-top', 0],
    ['sky-low', 1]
  ]);
  const stars = light === 'night' ? STARS.map(([share, y]) => circle('star', share * w, y, 1.3)) : [];
  return sky + rect('', { width: w, height: h }, { fill: id }) + stars.join('');
}

/** Distant ridges, fainter the shorter the sight. */
export function ridges({ frame: { w, h }, air, dark, grey }: Scene): string {
  const seen = 1 - clamp(air.haze * 1.3);
  if (dark || grey || seen <= 0.05) return '';
  const d = `M0 ${f(h * 0.62 + 12)}l${f(w * 0.09)} -13 ${f(w * 0.05)} 7 ${f(w * 0.08)} -17 ${f(w * 0.07)} 13 ${f(w * 0.09)} -9 ${f(w * 0.09)} 15 ${f(w * 0.12)} -19 ${f(w * 0.1)} 11 ${f(w * 0.1)} -14 ${f(w * 0.21)} 16V${h}H0z`;
  return path('far-ridges', d, { seen });
}
export const highCloud = ({ air, storm, frame: { w }, tall }: Scene): string =>
  air.highCloud > 0.3 && !storm ? cirrus(w * 0.24, w, 5, tall ? 26 : 15, air.highCloud) : '';

export function wave(scene: Scene): string {
  const { air, storm, geo, launchY, frame, tall } = scene;
  const [band] = air.wave;
  if (!band || storm) return '';
  const { w } = frame;
  const top = Math.max(6, geo.y(Math.min(band.hi, geo.hi)));
  const foot = Math.max(top + 26, Math.min(launchY - 34, geo.y(band.lo)));
  /* a small picture needs the room for the lee warning */
  const lines = isLee(scene) && !tall ? '' : waves(w * 0.3, w, top, foot, clamp(band.value / 2.5));
  return lines + (air.decks.some(({ isLens }) => isLens) ? lens(w * 0.8, top + 16, tall ? 62 : 48) : '');
}

export function inversions({ air, storm, geo, frame: { id, w, h }, tall }: Scene): string {
  if (storm) return '';
  const across = (y: number): readonly Pt[] => flat(-4, w + 4, y);
  return air.inversions
    .filter(({ lo }) => lo < geo.hi)
    .map(({ lo, hi, strength, onGround }, n) => {
      const y = clamp(geo.y(onGround ? hi : lo), 9, h - 12);
      const below = across(onGround ? h + 4 : y + (tall ? 34 : 20));
      return inversion(`${id}i${n}`, { edge: across(y), above: across(y - 12), below, strength, onGround });
    })
    .join('');
}

/** Places of cumulus as shares of the width, and their size. The first is beside launch, clear of the numbers. */
const PUFFS = [
  [0.8, 1],
  [0.61, 0.82],
  [0.965, 0.66],
  [0.7, 0.55],
  [0.9, 0.6]
] as const;
const puffsOf = ({ cover }: ThermalCloud) => PUFFS.slice(0, Math.round(clamp(cover * 9, 1, 5)));
/** The base of the cumulus, px, or null if there are none to see. */
function cumulusBase({ air: { thermalCloud }, storm, geo, launchY, tall }: Scene): number | null {
  if (!thermalCloud || storm) return null;
  const y = tall ? geo.y(thermalCloud.lo) : Math.max(geo.y(thermalCloud.lo), 15);
  return y < launchY + 40 ? y : null;
}
export function cumulus(scene: Scene): string {
  const { air, geo, frame, tall } = scene;
  const { thermalCloud } = air;
  const { w } = frame;
  const base = cumulusBase(scene);
  if (!thermalCloud || base === null) return '';
  const deep = clamp(base - geo.y(thermalCloud.hi), 0, tall ? 70 : base);
  const grey = thermalCloud.kind !== 'cumulus' && thermalCloud.cover > R.coverGrey;
  const puffs = puffsOf(thermalCloud).map(([at, size], seed) =>
    cloud(w * at, base, 52 * size * (tall ? 1.25 : 1), Math.max(24 * size, deep * size), { grey, seed })
  );
  const pull = thermalCloud.cloudSuck && tall ? updraft(w * 0.8, base + 2, air.lift?.climb ?? 2) : '';
  return puffs.join('') + pull;
}
/** Where the base that failed a check has its number if the ridge hides the clouds: over the valley. Shares of the width. */
const OVER_VALLEY = [0.5, 0.42] as const;
/** Least distance of the middle of the number from the windsock, px. */
const BESIDE_SOCK = 32;
/** The base in numbers, on a cloud. On the slope below it the number would read as the height of a ridge. */
export function cumulusNumber(scene: Scene): string {
  const { air, geo, layers, frame } = scene;
  const { thermalCloud } = air;
  const base = cumulusBase(scene);
  if (!thermalCloud || base === null) return '';
  if (layers.some(({ cover, lo }) => cover > R.coverFew && lo <= thermalCloud.lo)) return '';
  const y = Math.max(15, base - 3);
  const text = frame.height(thermalCloud.lo);
  const verdict = cloudVerdict(scene, thermalCloud.lo);
  const isInAir = (x: number) => [-18, 0, 18].every(aside => geo.ground(Math.min(frame.w, x + aside)) > y);
  const onClouds = puffsOf(thermalCloud).map(([at]) => Math.max(at * frame.w, geo.launchX + BESIDE_SOCK));
  const overValley = verdict ? OVER_VALLEY.map(share => share * frame.w) : [];
  const x = freePlace(scene, [...onClouds, ...overValley].filter(isInAir), y, text);
  return x === undefined ? '' : number(frame, x, y, text, { verdict, anchor: 'middle', size: 'md' });
}

interface Climb {
  readonly climb: number;
  readonly height: number;
  readonly torn: boolean;
  /** Where it ends, and where its number is, px. */
  readonly top: number;
  readonly x: number;
  /** The smallest `x` beside the compass in the corner. */
  readonly edge: number;
}
function climbOf({ air: { lift }, storm, inCloud, geo, place, tall }: Scene): Climb | null {
  if (!lift || storm || inCloud) return null;
  const top = Math.max(24, geo.y(lift.top));
  const edge = place.sectors && top < 74 ? 86 : 30;
  return {
    climb: lift.climb,
    height: lift.top,
    torn: lift.torn,
    top,
    edge,
    x: Math.max(edge, geo.launchX - (tall ? 118 : 122))
  };
}
export function climbs(scene: Scene): string {
  const it = climbOf(scene);
  if (!it) return '';
  const { geo, frame } = scene;
  const x = Math.max(Math.min(it.edge, 70), Math.min(it.x, geo.launchX - 106));
  const foot = Math.min(geo.ground(it.x) - 8, frame.h - 30);
  return climbArrows(x, it.top + 13, Math.max(it.top + 13, foot), it.climb, it.torn);
}
export function climbNumber(scene: Scene): string {
  const it = climbOf(scene);
  const { frame, geo, launchY } = scene;
  if (!it || hidesLift(scene)) return '';
  /* one line higher where the wind on launch needs the room */
  const isCrowded = it.x > geo.launchX - 112 && Math.abs(it.top - 3 - (launchY - 14)) < 21;
  const y = Math.max(14, isCrowded ? launchY - 36 : it.top - 3);
  return liftNumber(frame, it.x, y, { climb: it.climb, top: it.height });
}
