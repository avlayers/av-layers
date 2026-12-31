/**
 * The sounding: temperature and dew point by height at one hour. The temperature scale is skewed along the dry adiabat, so a thermal rises
 * straight up until its line crosses that of the temperature.
 */
import { DRY_LAPSE_K_PER_KM } from '@av/thermodynamics/constants';
import { liftStep } from '@av/tokens';
import { airAt, climbAt, groundAir, RULES as R, type Air, type Lift, type Place } from '@av/air';
import { clamp, f, mix } from '@av/air/math';
import { climbArrows, flake, flat, flock, fog, inversion, layer, polyline, type Pt } from '../shapes/index.ts';
import { gradient, group, path, words, type Stop } from '../svg.ts';

interface ColumnFrame {
  readonly id: string;
  /** Edges of the curves, px, the scale of heights, and its ends, m. */
  readonly x0: number;
  readonly x1: number;
  readonly y: (height: number) => number;
  readonly lo: number;
  readonly hi: number;
  /** Round temperatures with a line, °C, and their labels. The freezing level always has one. */
  readonly isotherms: readonly { readonly level: number; readonly text: string }[];
}
export interface Column {
  readonly art: string;
  /** Where the thermal rises, px. */
  readonly thermal: number | null;
  /** Temperature on launch from which thermals rise well above it, °C, and its place, px. Null if they already do, or cannot today. */
  readonly trigger: { readonly temp: number; readonly at: Pt } | null;
}

/** Cooling of rising dry air, °C per km. */
const DRY = DRY_LAPSE_K_PER_KM;
const SOUNDING = { minStepM: 20, intervals: 90, minSamples: 3, marginC: 1.5, gapSteps: 1.5 } as const;
interface Sample {
  readonly z: number;
  readonly temp: number;
  readonly dew: number | null;
}
/** The dew point is in the picture up to this far below the lowest temperature, °C. Drier air would make everything else too narrow. */
const DRIEST = 20;
interface Sounding {
  readonly air: Air;
  readonly frame: ColumnFrame;
  readonly foot: number;
  /** Metres between two samples. */
  readonly step: number;
  readonly samples: readonly Sample[];
  /** A temperature brought down to the ground along the dry adiabat, °C. */
  readonly lean: (temp: number, z: number) => number;
  readonly x: (temp: number, z: number) => number;
}

/** Null without enough data to draw. */
function soundingOf(air: Air, frame: ColumnFrame): Sounding | null {
  const { hour } = air;
  const { lo, hi, x0, x1 } = frame;
  const foot = Math.max(lo, hour.ground);
  const step = Math.max(SOUNDING.minStepM, (hi - foot) / SOUNDING.intervals);
  const samples: Sample[] = [];
  for (let z = foot; z <= hi; z += step) {
    const at = airAt(hour, z);
    if (at) samples.push({ z, temp: at.temp, dew: at.dew });
  }
  if (samples.length < SOUNDING.minSamples) return null;
  const lean = (temp: number, z: number) => temp + (DRY * (z - foot)) / 1000;
  const temps = samples.map(({ temp, z }) => lean(temp, z));
  const dews = samples.flatMap(({ dew, z }) => (dew === null ? [] : [lean(dew, z)]));
  const coldest = Math.min(...temps);
  const left = Math.max(Math.min(...dews, coldest), coldest - DRIEST) - SOUNDING.marginC;
  const right = Math.max(...temps) + SOUNDING.marginC;
  const x = (temp: number, z: number) => x0 + ((lean(temp, z) - left) / (right - left)) * (x1 - x0);
  return { air, frame, foot, step, samples, lean, x };
}
const inside = ({ x0, x1 }: ColumnFrame, x: number): number => clamp(x, x0, x1);

function clouds({ air, frame, foot }: Sounding): string {
  const { id, x0, x1, y, hi } = frame;
  const across = (z: number): readonly Pt[] => flat(x0, x1, y(z));
  const banks = (band: { readonly lo: number; readonly hi: number }, cover: number, seed: number) =>
    flock(
      x0,
      x1,
      () => y(Math.min(band.hi, hi + 200)),
      () => y(band.lo),
      cover,
      { size: 44, seed }
    );
  const decks = air.decks.map((deck, i) => {
    if (deck.lo > hi) return '';
    if (deck.cover < R.coverFull) return banks(deck, deck.cover, i * 5);
    const top = across(Math.min(deck.hi, hi + 200));
    return layer(top, across(deck.lo), { id: `${id}k${i}`, bump: 26, cover: deck.cover });
  });
  const cumulus =
    air.thermalCloud && air.thermalCloud.lo < hi ? banks(air.thermalCloud, air.thermalCloud.cover, 3) : '';
  const art = decks.join('') + cumulus + (air.fog === null ? '' : fog(across(air.fog), y(foot), `${id}g`));
  return group('clouds', art);
}

interface Isotherm {
  readonly line: string;
  readonly label: string;
}
/** A line of equal temperature. The one without a text is the freezing level. */
function isotherm({ frame, foot, x }: Sounding, temp: number, text = ''): Isotherm | null {
  const { x0, x1, y, hi } = frame;
  const low: Pt = [x(temp, foot), y(foot)];
  const high: Pt = [x(temp, hi), y(hi)];
  if (high[0] < x0 || low[0] > x1) return null;
  const cut = (at: number): Pt => [at, low[1] + ((high[1] - low[1]) * (at - low[0])) / (high[0] - low[0] || 1)];
  const from = low[0] < x0 ? cut(x0) : low;
  const to = high[0] > x1 ? cut(x1) : high;
  const d = `M${f(from[0])} ${f(from[1])}L${f(to[0])} ${f(to[1])}`;
  const at = clamp(to[0], x0 + 12, x1 - 10);
  const height = to[1] < 16 ? 13 : to[1] + 4;
  if (!text) return { line: path('freezing-level', d), label: flake(at, Math.max(11, height - 4), 6.5) };
  return {
    line: path('grid-line', d),
    label: words('axis-number', at, height, text, { size: 'xs', anchor: 'middle' })
  };
}
const isotherms = (sounding: Sounding): readonly Isotherm[] =>
  [isotherm(sounding, 0), ...sounding.frame.isotherms.map(({ level, text }) => isotherm(sounding, level, text))].filter(
    one => one !== null
  );

const inversions = ({ air, frame, foot }: Sounding): string =>
  air.inversions
    .map(({ lo, hi, strength, onGround }, i) => {
      const { id, x0, x1, y } = frame;
      if (lo > frame.hi) return '';
      const base = y(Math.max(lo, foot));
      const top = Math.min(y(Math.min(hi, frame.hi)), base - 6);
      const across = (at: number): readonly Pt[] => flat(x0, x1, at);
      const [edge, above, below] = onGround
        ? [across(top), across(top - 12), across(base)]
        : [across(base), across(top), undefined];
      return inversion(`${id}l${i}`, { edge, above, ...(below && { below }), strength, onGround });
    })
    .join('');

function thermalX({ air, frame, x }: Sounding): number | null {
  if (!air.lift) return null;
  const { top } = air.lift;
  const temp = (airAt(air.hour, top) ?? airAt(air.hour, Math.min(top, frame.hi)))?.temp;
  return temp === undefined ? null : inside(frame, x(temp, top));
}
/** Heights at which the colour of a thermal is read. */
const BANDS = 40;
/** The bands of the climb rate from the top of a thermal to its foot, with sharp edges. */
function bandsOf(lift: Lift, top: number, foot: number): readonly Stop[] {
  const height = (i: number): number => mix(top, foot, (i + 0.5) / BANDS);
  const step = (i: number): string => liftStep(climbAt(lift, height(i)));
  return Array.from({ length: BANDS }, (_, i) => i)
    .filter(i => i === 0 || step(i) !== step(i - 1))
    .flatMap((from, n, all): Stop[] => {
      const is = { lift: step(from) };
      return [
        ['lift', from / BANDS, is],
        ['lift', (all[n + 1] ?? BANDS) / BANDS, is]
      ];
    });
}
/** The thermal, from the ground to the top of the lift. */
function thermal({ air: { lift }, frame, foot }: Sounding, x: number | null): string {
  if (!lift || x === null) return '';
  const wide = 15;
  const highest = Math.min(lift.top, frame.hi);
  const top = frame.y(highest);
  const base = frame.y(foot);
  const name = `${frame.id}t`;
  const d = `M${f(x - wide * 0.55)} ${f(base)}L${f(x - wide)} ${f(top + 13)}q0 -13 ${wide} -13t${wide} 13L${f(x + wide * 0.55)} ${f(base)}Z`;
  const bands = gradient(name, bandsOf(lift, highest, foot));
  return (
    bands + path('thermal', d, { fill: name }) + (lift.torn ? climbArrows(x, top + 23, base + 5, lift.climb, true) : '')
  );
}
/** V2 trigger heuristic (#1542). Search the dry adiabat through launch and suppress tiny or extreme warming requirements. */
const TRIGGER = { aboveLaunchM: 250, stepM: 50, floorC: -99, minWarmingC: 0.3, maxWarmingC: 25 } as const;
type Slope = Pick<Place, 'launch'>;
/** The ground of the model can be higher than launch, or lower. */
function triggerOf({ air, frame, foot, lean, x }: Sounding, { launch }: Slope): Column['trigger'] {
  const { hour, lift } = air;
  const goal = Math.max(launch, foot) + TRIGGER.aboveLaunchM;
  /* more than 1,000 m below the model's ground the trigger keeps its distance from the model's own value (docs/science.md) */
  const now = groundAir(hour, launch).temp ?? hour.temp;
  if (lift || hour.temp === null || now === null || !airAt(hour, goal)) return null;
  let need: number = TRIGGER.floorC;
  for (let z = foot; z <= goal; z += TRIGGER.stepM) {
    const at = airAt(hour, z);
    if (at) need = Math.max(need, lean(at.temp, z));
  }
  /* below the ground of the model as far from the temperature at launch as at that ground, also where `groundAir` ends */
  const temp = launch < foot ? now + need - hour.temp : need + (DRY * (foot - launch)) / 1000;
  const isPossible = need > hour.temp + TRIGGER.minWarmingC && need < hour.temp + TRIGGER.maxWarmingC;
  if (!isPossible || temp <= now) return null;
  return { temp, at: [inside(frame, x(need, foot)), frame.y(Math.max(launch, foot))] };
}

/** One curve, with a gap where data is missing or outside of the picture. */
function curve(name: string, { samples, step, frame, x }: Sounding, pick: (sample: Sample) => number | null): string {
  const runs: Pt[][] = [[]];
  let last = -Infinity;
  for (const sample of samples) {
    const temp = pick(sample);
    const at = temp === null ? NaN : x(temp, sample.z);
    const isShown = at >= frame.x0 && at <= frame.x1;
    if (!isShown || sample.z - last > step * SOUNDING.gapSteps) runs.push([]);
    if (isShown) runs.at(-1)!.push([at, frame.y(sample.z)]);
    last = sample.z;
  }
  const d = runs
    .filter(run => run.length > 1)
    .map(polyline)
    .join('');
  return path('curve halo', d) + path(`curve ${name}`, d);
}

export function paintColumn(air: Air, place: Slope, frame: ColumnFrame): Column {
  const sounding = soundingOf(air, frame);
  if (!sounding) return { art: '', thermal: null, trigger: null };
  const x = thermalX(sounding);
  const warmth = isotherms(sounding);
  const art = [
    clouds(sounding),
    ...warmth.map(({ line }) => line),
    inversions(sounding),
    thermal(sounding, x),
    curve('dew', sounding, ({ dew }) => dew),
    curve('temperature', sounding, ({ temp }) => temp),
    ...warmth.map(({ label }) => label)
  ];
  return { art: group('sounding-art', art.join('')), thermal: x, trigger: triggerOf(sounding, place) };
}
