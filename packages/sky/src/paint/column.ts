/**
 * The sounding: temperature and dew point from the ground up, at one hour.
 *
 * It is leaned so that rising dry air goes straight up. That makes it readable without lessons: the bubble climbs its own
 * upright line and stops where the red line bends across it. Where red and blue meet there is cloud. Heights, colours and
 * signs are the same as in the picture of the day.
 */
import { INK } from '../ink.ts';
import { clamp, f } from '../math.ts';
import { airAt, type Air } from '../read/index.ts';
import { RULES as R } from '../rules.ts';
import { flake, flock, fog, ladder, layer, LINE, type Pt } from '../shapes/index.ts';
import { liftTone } from '../tones.ts';

interface ColumnFrame {
  readonly id: string;
  /** Paper: left and right edge of the curves, the height scale, and the heights at the bottom and top. */
  readonly x0: number;
  readonly x1: number;
  readonly y: (height: number) => number;
  readonly lo: number;
  readonly hi: number;
  /** °C in the pilot's unit, without the unit. */
  readonly degrees: (celsius: number) => string;
}
interface Column {
  readonly art: string;
  /** Where the bubble's line stands, for the wing on top of it. */
  readonly bubble: number | null;
  /** Surface temperature the ground needs before thermals reach `launch`, °C, or null when they already do or never will. */
  readonly trigger: number | null;
}

/** °C per km: how fast rising dry air cools. */
const DRY = 9.8;
interface Sample {
  readonly z: number;
  readonly temp: number;
  readonly dew: number | null;
}
interface Sounding {
  readonly air: Air;
  readonly frame: ColumnFrame;
  readonly foot: number;
  /** Metres between two samples. */
  readonly step: number;
  readonly samples: readonly Sample[];
  /** A temperature as it is drawn: what air from the ground would have been. */
  readonly lean: (temp: number, z: number) => number;
  readonly x: (temp: number, z: number) => number;
}

/** Both curves in even steps, and a scale that holds them. Null when there is too little to draw. */
function soundingOf(air: Air, frame: ColumnFrame): Sounding | null {
  const { hour } = air;
  const { lo, hi, x0, x1 } = frame;
  const foot = Math.max(lo, hour.ground);
  const step = Math.max(20, (hi - foot) / 90);
  const samples: Sample[] = [];
  for (let z = foot; z <= hi; z += step) {
    const at = airAt(hour, z);
    if (at) samples.push({ z, temp: at.temp, dew: at.dew });
  }
  if (samples.length < 3) return null;
  const lean = (temp: number, z: number) => temp + (DRY * (z - foot)) / 1000;
  const temps = samples.map(({ temp, z }) => lean(temp, z));
  const dews = samples.flatMap(({ dew, z }) => (dew === null ? [] : [lean(dew, z)]));
  /* very dry air would squeeze everything else, so the dew line may leave the paper on the left */
  const coldest = Math.min(...temps);
  const left = Math.min(coldest, Math.max(Math.min(...dews, coldest), coldest - 14)) - 1.5;
  const right = Math.max(...temps) + 1.5;
  const x = (temp: number, z: number) => x0 + ((lean(temp, z) - left) / (right - left)) * (x1 - x0);
  return { air, frame, foot, step, samples, lean, x };
}
const inside = ({ x0, x1 }: ColumnFrame, x: number): number => clamp(x, x0, x1);

/** Clouds first: a layer is a layer here too. */
function clouds({ air, frame, foot }: Sounding): string {
  const { id, x0, x1, y, hi } = frame;
  const across = (z: number): readonly Pt[] => [
    [x0, y(z)],
    [(x0 + x1) / 2, y(z)],
    [x1, y(z)]
  ];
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
    if (deck.cover < R.coverFull) return `<g opacity=".8">${banks(deck, deck.cover, i * 5)}</g>`;
    const top = across(Math.min(deck.hi, hi + 200));
    return `<g opacity="${f(0.45 + 0.4 * deck.cover)}">${layer(top, across(deck.lo), { id: `${id}k${i}`, bump: 26, dark: 0.35 })}</g>`;
  });
  const heap = air.heap && air.heap.lo < hi ? `<g opacity=".85">${banks(air.heap, air.heap.cover, 3)}</g>` : '';
  return decks.join('') + heap + (air.fog === null ? '' : fog(across(air.fog), y(foot), `${id}g`));
}

interface Isotherm {
  readonly line: string;
  readonly label: string;
}
/** Lines of equal temperature lean, because the paper does; freezing is the blue one. */
function isotherm({ frame, foot, x }: Sounding, temp: number): Isotherm | null {
  const { x0, x1, y, hi, degrees } = frame;
  const low: Pt = [x(temp, foot), y(foot)];
  const high: Pt = [x(temp, hi), y(hi)];
  if (high[0] < x0 || low[0] > x1) return null;
  const cut = (at: number): Pt => [at, low[1] + ((high[1] - low[1]) * (at - low[0])) / (high[0] - low[0] || 1)];
  const from = low[0] < x0 ? cut(x0) : low;
  const to = high[0] > x1 ? cut(x1) : high;
  const d = `M${f(from[0])} ${f(from[1])}L${f(to[0])} ${f(to[1])}`;
  const at = clamp(to[0], x0 + 12, x1 - 10);
  const height = to[1] < 16 ? 13 : to[1] + 4;
  if (temp === 0)
    return {
      line: `<path d="${d}" stroke="${INK.ice}" stroke-opacity="0.75" stroke-width="1.8" stroke-dasharray=".5 5" stroke-linecap="round"/>`,
      label: flake(at, Math.max(11, height - 4), 6.5)
    };
  return {
    line: `<path d="${d}" stroke="${INK.ink}" stroke-opacity="0.13" stroke-width="1"/>`,
    label: `<text x="${f(at)}" y="${f(height)}" font-size="12" font-weight="640" text-anchor="middle" fill="${INK.inkSoft}" stroke="${INK.skyTop}" stroke-width="3" stroke-opacity=".8" paint-order="stroke">${degrees(temp)}</text>`
  };
}
const isotherms = (sounding: Sounding): readonly Isotherm[] =>
  Array.from({ length: 12 }, (_, i) => isotherm(sounding, i * 10 - 60)).filter(one => one !== null);

/** Lids: the same brown line and warm glow as in the day. */
const lids = ({ air, frame, foot }: Sounding): string =>
  air.lids
    .map(({ lo, hi, strength, onGround }, i) => {
      const { id, x0, x1, y } = frame;
      if (lo > frame.hi) return '';
      const base = y(Math.max(lo, foot));
      const top = Math.min(y(Math.min(hi, frame.hi)), base - 6);
      return `<defs><linearGradient id="${id}l${i}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.lidFill}" stop-opacity=".05"/><stop offset="1" stop-color="${INK.lidFill}" stop-opacity="${f(0.35 + 0.4 * strength)}"/></linearGradient></defs><rect x="${f(x0)}" y="${f(top)}" width="${f(x1 - x0)}" height="${f(base - top)}" fill="url(#${id}l${i})"/><path d="M${f(x0)} ${f(onGround ? top : base)}H${f(x1)}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.6 * strength)}" stroke-linecap="round"/>`;
    })
    .join('');

/** Where the bubble's line stands on paper. */
function bubbleX({ air, frame, x }: Sounding): number | null {
  if (!air.lift) return null;
  const { top } = air.lift;
  const temp = (airAt(air.hour, top) ?? airAt(air.hour, Math.min(top, frame.hi)))?.temp;
  return temp === undefined ? null : inside(frame, x(temp, top));
}
/** The bubble: straight up from the ground to the top of the lift. */
function bubble({ air, frame, foot }: Sounding, x: number | null): string {
  const { lift } = air;
  if (!lift || x === null) return '';
  const wide = 15;
  const top = frame.y(Math.min(lift.top, frame.hi));
  const base = frame.y(foot);
  const body = `<path d="M${f(x - wide * 0.55)} ${f(base)}L${f(x - wide)} ${f(top + 13)}q0 -13 ${wide} -13t${wide} 13L${f(x + wide * 0.55)} ${f(base)}Z" fill="${liftTone(lift.climb)}" fill-opacity=".95" stroke="${INK.liftEdge}" stroke-opacity=".5" stroke-width="1.3"/>`;
  const count = Math.min(Math.max(1, Math.round(lift.climb)), Math.floor((base - top - 18) / 12) + 1);
  if (count < 1) return body;
  const arrows = ladder(x, top + 23, count, { half: 6, rise: 6, step: 11 });
  return `${body}<path d="${arrows}" ${LINE} stroke="${INK.white}" stroke-width="2.6"${lift.torn ? ' stroke-dasharray="3 3"' : ''}/>`;
}
/** How warm the ground has to get before its bubbles make it to launch and a little above. */
function triggerOf({ air, foot, lean }: Sounding, launch: number): number | null {
  const { hour, lift } = air;
  const goal = launch + 250;
  if (lift || launch <= foot || hour.temp === null || !airAt(hour, goal)) return null;
  let need = -99;
  for (let z = foot; z <= goal; z += 50) {
    const at = airAt(hour, z);
    if (at) need = Math.max(need, lean(at.temp, z));
  }
  return need > hour.temp + 0.3 && need < hour.temp + 25 ? need : null;
}

/** One curve. A gap in the data stays a gap in the line. */
function curve(
  { samples, step, frame, x }: Sounding,
  pick: (sample: Sample) => number | null,
  ink: string,
  width: number
) {
  const runs: Pt[][] = [[]];
  let last = -Infinity;
  for (const sample of samples) {
    const temp = pick(sample);
    if (temp === null || sample.z - last > step * 1.5) runs.push([]);
    if (temp !== null) runs.at(-1)!.push([inside(frame, x(temp, sample.z)), frame.y(sample.z)]);
    last = sample.z;
  }
  const d = runs
    .filter(run => run.length > 1)
    .map(run => run.map(([px, py], i) => `${i ? 'L' : 'M'}${f(px)} ${f(py)}`).join(''))
    .join('');
  return `<path d="${d}" ${LINE} stroke="${INK.white}" stroke-opacity=".75" stroke-width="${width + 2.6}"/><path d="${d}" ${LINE} stroke="${ink}" stroke-width="${width}"/>`;
}

export function paintColumn(air: Air, launch: number, frame: ColumnFrame): Column {
  const sounding = soundingOf(air, frame);
  if (!sounding) return { art: '', bubble: null, trigger: null };
  const at = bubbleX(sounding);
  const warmth = isotherms(sounding);
  const art = [
    clouds(sounding),
    ...warmth.map(({ line }) => line),
    lids(sounding),
    bubble(sounding, at),
    curve(sounding, ({ dew }) => dew, INK.rain, 2.7),
    curve(sounding, ({ temp }) => temp, INK.no, 3.1),
    ...warmth.map(({ label }) => label)
  ];
  return { art: art.join(''), bubble: at, trigger: triggerOf(sounding, launch) };
}
