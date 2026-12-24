/**
 * Joins hours into things that last: this lid from 6 to 11, that front at 14. Pictures and words both work from things.
 */
import type { Hour } from './hour.ts';
import { at } from './air.ts';
import { isNum, polar, turn } from './math.ts';
import { read, windAt, type Air, type Band } from './read.ts';
import { RULES as R } from './rules.ts';

export type Kind =
  | 'lift'
  | 'lid'
  | 'deck'
  | 'heap'
  | 'fog'
  | 'veil'
  | 'rain'
  | 'snow'
  | 'sleet'
  | 'glaze'
  | 'storm'
  | 'wave'
  | 'sink'
  | 'shear'
  | 'icing'
  | 'front'
  | 'breeze'
  | 'outflow'
  | 'haze';

/** One thing over time. The arrays run along `hours`; heights are metres above sea level. */
export interface Thing {
  readonly kind: Kind;
  readonly hours: readonly number[];
  readonly lo: readonly number[];
  readonly hi: readonly number[];
  readonly k: readonly number[];
  /** Extra facts for words and readouts: degrees for a lid, cover for a deck, old and new wind for a front. */
  readonly fact: Readonly<Record<string, number | string | boolean>>;
}
export interface Day {
  readonly airs: readonly Air[];
  readonly things: readonly Thing[];
}

interface Open {
  hours: number[];
  lo: number[];
  hi: number[];
  k: number[];
  fact: Record<string, number | string | boolean>;
}

/** Follow bands from hour to hour. Two bands are the same thing if they overlap or nearly touch. */
function follow(
  airs: readonly Air[],
  kind: Kind,
  pick: (a: Air) => readonly Band[],
  fact: (b: Band, a: Air) => Open['fact'] = () => ({}),
  reach = 250
): Thing[] {
  const done: Thing[] = [];
  let open: Open[] = [];
  const close = (o: Open) => done.push({ kind, ...o });
  airs.forEach((a, i) => {
    const gap = i > 0 && a.hour.hour - airs[i - 1].hour.hour > 3.5;
    const bands = pick(a);
    const next: Open[] = [];
    const used = new Set<Open>();
    for (const b of bands) {
      let best: Open | null = null;
      let fit = -reach;
      if (!gap)
        for (const o of open) {
          if (used.has(o)) continue;
          const e = Math.min(b.hi, o.hi.at(-1)!) - Math.max(b.lo, o.lo.at(-1)!);
          if (e > fit) {
            fit = e;
            best = o;
          }
        }
      const o: Open = best ?? { hours: [], lo: [], hi: [], k: [], fact: {} };
      used.add(o);
      o.hours.push(a.hour.hour);
      o.lo.push(b.lo);
      o.hi.push(b.hi);
      o.k.push(b.k);
      const more = fact(b, a);
      for (const key in more) {
        const v = more[key];
        const old = o.fact[key];
        o.fact[key] =
          typeof v === 'number' && typeof old === 'number' ? Math.max(v, old) : v === true || old === true ? true : v;
      }
      next.push(o);
    }
    for (const o of open) if (!used.has(o)) close(o);
    open = next;
  });
  open.forEach(close);
  return done;
}

/** New air arriving at the ground: the wind turns and the temperature falls out of step with the day. */
function arrivals(airs: readonly Air[]): Thing[] {
  const out: Thing[] = [];
  for (let i = 1; i < airs.length; i++) {
    const a = airs[i - 1].hour;
    const b = airs[i].hour;
    const c = airs[i + 1]?.hour ?? b;
    if (!isNum(a.u) || !isNum(a.v) || !isNum(b.u) || !isNum(b.v) || b.hour - a.hour > 1.5) continue;
    const p = polar(a.u, a.v);
    const q = polar(b.u, b.v);
    const jump = Math.hypot(b.u - a.u, b.v - a.v);
    const swing = turn(p.from, q.from);
    if (!((swing >= R.turn && Math.min(p.speed, q.speed) >= R.turnWind) || jump >= 5.5)) continue;
    /* how deep the new air is: up to where the wind has not changed yet */
    let deep = b.ground;
    for (const l of b.levels) {
      const w = windAt(a, l.z);
      if (l.z > b.ground + 3000 || !w || !isNum(l.u) || !isNum(l.v) || Math.hypot(l.u - w.u, l.v - w.v) < 2.5) break;
      deep = l.z;
    }
    /* the day itself warms or cools the ground: compare with the hour before */
    const usual =
      i > 1 && isNum(a.temp) && isNum(airs[i - 2].hour.temp)
        ? Math.max(-0.8, Math.min(1.5, a.temp - airs[i - 2].hour.temp!))
        : 0;
    const cooler = isNum(b.temp) && isNum(a.temp) ? a.temp + usual - Math.min(b.temp, c.temp ?? b.temp) : 0;
    const wetter = isNum(b.dew) && isNum(a.dew) ? b.dew - a.dew : 0;
    const high = b.ground + 1500;
    const ta = at(a.levels, 'temp', high);
    const tb = at(b.levels, 'temp', high);
    const wa = windAt(a, high);
    const wb = windAt(b, high);
    const aloft =
      (isNum(ta) && isNum(tb) && ta - tb >= 1) || (!!wa && !!wb && turn(wa.from, wb.from) >= 35 && wb.speed >= 5);
    const stormy = [airs[i - 1], airs[i], airs[i - 2]].some(x => x && (x.storm ?? 0) >= 2);
    /* a front stays; air blown out of a storm does not */
    const later = airs[i + 3]?.hour ?? airs.at(-1)!.hour;
    const stays =
      isNum(later.u) &&
      isNum(later.v) &&
      turn(polar(later.u, later.v).from, q.from) < 45 &&
      (!isNum(later.temp) || !isNum(a.temp) || later.temp < a.temp - 2);
    const kind: Kind | null =
      aloft && cooler >= 0.5 && (stays || !stormy)
        ? 'front'
        : stormy
          ? 'outflow'
          : cooler >= 1 && deep - b.ground < 1400
            ? 'breeze'
            : null;
    if (!kind || out.some(o => o.kind === kind && b.hour - o.hours[0] < 4)) continue;
    const top =
      kind === 'front' ? Math.max(deep, b.ground + 1800) : Math.max(b.ground + 250, Math.min(deep, b.ground + 1100));
    out.push({
      kind,
      hours: [(a.hour + b.hour) / 2],
      lo: [b.ground],
      hi: [top],
      k: [q.speed],
      fact: { was: p.from, now: q.from, wasSpeed: p.speed, speed: q.speed, cooler, wetter }
    });
  }
  return out;
}

export function readDay(hours: readonly Hour[]): Day {
  const airs = hours.map(read);
  const one = (b: Band | null): Band[] => (b ? [b] : []);
  const things: Thing[] = [
    ...follow(airs, 'veil', a =>
      a.veil > 0.3 ? [{ lo: a.hour.bands.mid, hi: a.hour.bands.mid + 2000, k: a.veil }] : []
    ),
    ...follow(airs, 'sink', a => a.sink, undefined, 1500),
    ...follow(airs, 'wave', a => a.wave, undefined, 1500),
    ...follow(
      airs,
      'lid',
      a => a.lids,
      (_, a) => ({ gain: Math.max(...a.lids.map(l => l.gain)) }),
      180
    ),
    ...follow(
      airs,
      'lift',
      a => (a.lift ? [{ lo: a.hour.ground, hi: a.lift.top, k: a.lift.climb }] : []),
      (_, a) => ({ blue: !!a.lift?.blue, torn: !!a.lift?.torn })
    ),
    ...follow(airs, 'shear', a => a.shear),
    ...follow(
      airs,
      'deck',
      a => a.decks,
      b => ({
        ice: (b as Air['decks'][number]).ice,
        level: (b as Air['decks'][number]).level,
        guess: (b as Air['decks'][number]).guess
      }),
      200
    ),
    ...follow(
      airs,
      'heap',
      a => one(a.heap && a.heap.kind !== 'tower' ? a.heap : null),
      (_, a) => ({ kind: a.heap!.kind, ice: a.heap!.ice, suck: a.heap!.suck }),
      600
    ),
    ...follow(
      airs,
      'heap',
      a => one(a.heap && a.heap.kind === 'tower' ? a.heap : null),
      (_, a) => ({ kind: 'tower', ice: a.heap!.ice, suck: true }),
      9e9
    ),
    ...follow(airs, 'icing', a => a.icing),
    ...(['rain', 'sleet', 'snow', 'glaze'] as const).flatMap(kind =>
      follow(
        airs,
        kind,
        a => (a.wet?.kind === kind ? [{ lo: a.hour.ground, hi: a.wet.from, k: a.wet.rate }] : []),
        (_, a) => ({ melts: a.wet?.melts ?? 0 }),
        9e9
      )
    ),
    ...follow(
      airs,
      'storm',
      a =>
        (a.storm ?? 0) >= 1
          ? [
              {
                lo: a.heap?.lo ?? a.wet?.from ?? a.hour.ground + 1500,
                hi: Math.max(a.heap?.hi ?? 0, a.hour.ground + 6000),
                k: a.storm!
              }
            ]
          : [],
      (_, a) => ({ dry: a.storm === 1 }),
      9e9
    ),
    ...follow(airs, 'fog', a => (a.fog === null ? [] : [{ lo: a.hour.ground, hi: a.fog, k: 1 }])),
    ...follow(airs, 'haze', a =>
      a.haze > 0.25 ? [{ lo: a.hour.ground, hi: a.lift?.top ?? a.hour.ground + 800, k: a.haze }] : []
    ),
    ...arrivals(airs)
  ];
  return { airs, things };
}
