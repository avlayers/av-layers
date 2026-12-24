/**
 * Reads one hour of numbers the way a forecaster would: where is the lid, which clouds, does it snow, is there wave.
 * Pure functions. Thresholds live in rules.ts, formulas in air.ts, drawing somewhere else entirely.
 */
import { at, cloudRh, liquidRh, wetBulb, pressureAt } from './air.ts';
import type { Hour, Level, Storm } from './hour.ts';
import { clamp, isNum, polar } from './math.ts';
import { RULES as R } from './rules.ts';

/** A layer between two heights, with how strong it is. */
export interface Band {
  readonly lo: number;
  readonly hi: number;
  readonly k: number;
}
interface Lid extends Band {
  /** °C warmer at the top than at the bottom */ readonly gain: number;
  readonly strong: boolean;
  readonly onGround: boolean;
}
export interface Deck extends Band {
  /** share of sky, 0–1 (= k) */ readonly cover: number;
  readonly ice: boolean;
  readonly level: 'low' | 'mid' | 'high';
  /** the model gave no cover for this height, so total cover stands in */ readonly guess: boolean;
}
interface Heap extends Band {
  readonly cover: number;
  readonly kind: 'cumulus' | 'spread' | 'tower';
  readonly ice: boolean;
  readonly suck: boolean;
}
type Wetness = 'rain' | 'snow' | 'sleet' | 'glaze';
interface Wet {
  readonly rate: number;
  readonly kind: Wetness;
  readonly heavy: boolean;
  /** height where falling snow turns to rain; null if it does not */ readonly melts: number | null;
  readonly from: number;
}
export interface Air {
  readonly hour: Hour;
  readonly lids: readonly Lid[];
  readonly decks: readonly Deck[];
  readonly heap: Heap | null;
  /** Top of the fog, or null. */
  readonly fog: number | null;
  /** High cloud above the levels the model gives us, share of sky. */
  readonly veil: number;
  /** Highest point where the air passes 0 °C, or the ground if it is freezing all the way up. */
  readonly freeze: number | null;
  /** A warm layer over freezing ground: rain that turns to ice. */
  readonly nose: Band | null;
  readonly wet: Wet | null;
  readonly storm: Storm | null;
  readonly wave: readonly Band[];
  readonly sink: readonly Band[];
  readonly shear: readonly Band[];
  readonly icing: readonly Band[];
  readonly lift: {
    readonly top: number;
    readonly climb: number;
    readonly blue: boolean;
    readonly torn: boolean;
  } | null;
  readonly haze: number;
  /** Inputs this hour does not have. */
  readonly missing: ReadonlySet<'wind' | 'gust' | 'cloud' | 'rain' | 'storm' | 'levels' | 'lift'>;
}

const span = (levels: readonly Level[], keep: (a: Level, b: Level) => number | null, join = 0): Band[] => {
  const out: { lo: number; hi: number; k: number }[] = [];
  for (let i = 1; i < levels.length; i++) {
    const k = keep(levels[i - 1], levels[i]);
    if (k === null) continue;
    const last = out.at(-1);
    const lo = levels[i - 1].z;
    const hi = levels[i].z;
    if (last && lo - last.hi <= join) {
      last.hi = hi;
      last.k = Math.max(last.k, k);
    } else out.push({ lo, hi, k });
  }
  return out;
};
const lapse = (a: Level, b: Level): number | null =>
  isNum(a.temp) && isNum(b.temp) && b.z > a.z ? ((b.temp - a.temp) / (b.z - a.z)) * 1000 : null;
/** The ground itself is the lowest level: 2 m temperature and 10 m wind belong to the column. */
const column = (h: Hour): Level[] => {
  const base: Level = { z: h.ground + 2, temp: h.temp, dew: h.dew, u: h.u, v: h.v, up: null };
  return [base, ...h.levels.filter(l => l.z > h.ground + 12)];
};

function lids(levels: readonly Level[], ground: number, ceiling: number): Lid[] {
  return span(
    levels,
    (a, b) => {
      const g = lapse(a, b);
      return g !== null && g > 0 && a.z < ceiling ? g : null;
    },
    R.lidJoin
  ).flatMap(b => {
    const gain = (at(levels, 'temp', b.hi) ?? 0) - (at(levels, 'temp', b.lo) ?? 0);
    return gain >= R.lidGain ? [{ ...b, gain, strong: gain >= R.lidStrong, onGround: b.lo - ground < 40 }] : [];
  });
}

/** Runs of levels where a value is at least `edge`, with their exact ends found by halving. */
function runs(levels: readonly Level[], value: (z: number) => number | null, edge: number): Band[] {
  const out: Band[] = [];
  const end = (dry: number, wet: number) => {
    let a = dry;
    let b = wet;
    for (let i = 0; i < 10; i++) {
      const m = (a + b) / 2;
      if ((value(m) ?? 0) >= edge) b = m;
      else a = m;
    }
    return b;
  };
  let lo: number | null = null;
  let k = 0;
  let last: number | null = null;
  for (const l of levels) {
    const v = value(l.z);
    if (v === null) continue;
    if (v >= edge) {
      if (lo === null) {
        lo = last === null ? l.z : end(last, l.z);
        k = v;
      }
      k = Math.max(k, v);
    } else if (lo !== null && last !== null) {
      out.push({ lo, hi: end(l.z, last), k });
      lo = null;
    }
    last = l.z;
  }
  if (lo !== null && last !== null) out.push({ lo, hi: last, k });
  return out;
}

type Part = Deck & { readonly full: boolean };
function decks(h: Hour, levels: readonly Level[], mixed: number): Deck[] {
  const rh = (z: number) => {
    const t = at(levels, 'temp', z);
    const d = at(levels, 'dew', z);
    return t === null || d === null ? null : cloudRh(t, Math.min(t, d));
  };
  /* saturated layers, and damp ones that never saturate but still hold broken cloud */
  const solid = runs(levels, rh, R.cloudEdge).filter(b => b.k >= R.cloudFull);
  const damp = runs(levels, rh, R.cloudRh).filter(b => b.k < R.cloudFull);
  const out: Part[] = [];
  for (const [list, full] of [
    [solid, true],
    [damp, false]
  ] as const)
    for (const b of list) {
      /* a thick layer can reach through more than one height band: each part takes the cover the model gives for its band */
      let lo = b.lo;
      for (const top of [h.bands.low, h.bands.mid, Infinity]) {
        const hi = Math.min(b.hi, top);
        if (hi <= lo + 15) continue;
        const mid = (lo + hi) / 2;
        const level = mid < h.bands.low ? 'low' : mid < h.bands.mid ? 'mid' : 'high';
        const given = h.cover[level];
        const guess = given === null;
        const cover = given ?? (full ? h.cover.all : null);
        if (cover !== null && cover > R.coverMin)
          out.push({ lo, hi, k: cover, cover, guess, level, full, ice: (at(levels, 'temp', hi) ?? 0) <= R.glaciated });
        lo = hi;
      }
    }
  out.sort((a, b) => a.lo - b.lo);
  /* the damp top of a mixed layer is not a cloud, and neither is damp air next to a real layer in the same band */
  const real = out.filter(
    d => d.full || !(d.hi <= Math.max(mixed, h.lift.base ?? 0) + 150 || out.some(o => o.full && o.level === d.level))
  );
  /* parts of one layer split by a band border and equally full are one deck again */
  return real.reduce<Deck[]>((a, d) => {
    const p = a.at(-1);
    if (p && d.lo - p.hi < 60 && Math.abs(d.cover - p.cover) < 0.2)
      a[a.length - 1] = {
        ...p,
        hi: d.hi,
        cover: Math.max(p.cover, d.cover),
        k: Math.max(p.k, d.k),
        ice: d.ice && p.ice,
        guess: p.guess && d.guess
      };
    else a.push(d);
    return a;
  }, []);
}

/** Top of the air that is saturated from the ground up, or null if the ground is not. */
function saturated(levels: readonly Level[]): number | null {
  let top: number | null = null;
  for (const l of levels) {
    if (!isNum(l.temp) || !isNum(l.dew)) continue;
    if (liquidRh(l.temp, Math.min(l.temp, l.dew)) < 0.95) break;
    top = l.z;
  }
  return top;
}

function heap(h: Hour, levels: readonly Level[], decks: readonly Deck[]): Heap | null {
  const { base, cloudTop, clouds, climb } = h.lift;
  const deep = decks.find(d => d.hi - d.lo > 4500 && d.lo < h.ground + 3000);
  if (deep && ((h.storm ?? 0) >= 2 || (h.cape ?? 0) >= 400))
    return {
      lo: Math.max(deep.lo, h.ground + 300),
      hi: deep.hi,
      k: 1,
      cover: 1,
      kind: 'tower',
      ice: (at(levels, 'temp', deep.hi) ?? 0) <= R.glaciated,
      suck: true
    };
  if (!clouds || clouds === 'none' || base === null || (climb ?? 0) < 0.2 || base - h.ground < 150) return null;
  const joined = decks.find(d => d.lo <= base + 180 && d.hi >= base - 80);
  const storm = (h.storm ?? 0) >= 2 || (!!joined && joined.hi - joined.lo > 4500 && (h.cape ?? 0) >= 400);
  let hi = Math.max(cloudTop ?? base, storm && joined ? joined.hi : base);
  const depth = hi - base;
  const low = h.cover.low ?? h.cover.all;
  const cover =
    clouds === 'spread'
      ? clamp(Math.max(low ?? 0, 0.72))
      : clamp(low !== null && low >= 0.08 ? low : 0.22 + depth / 3200, 0.1, 0.86);
  const kind = storm || depth > 3000 ? 'tower' : clouds === 'spread' ? 'spread' : 'cumulus';
  hi = Math.max(hi, base + 80);
  return {
    lo: base,
    hi,
    k: cover,
    cover,
    kind,
    ice: (at(levels, 'temp', hi) ?? 0) <= R.glaciated,
    suck: depth >= R.suckDepth && (climb ?? 0) >= R.suckClimb
  };
}

function wetness(
  h: Hour,
  levels: readonly Level[],
  decks: readonly Deck[],
  heap: Heap | null,
  nose: Band | null
): Wet | null {
  if (h.rain === null || h.rain < R.rainMin) return null;
  const p = h.pressure ?? pressureAt(h.ground);
  const wb = h.temp === null ? null : wetBulb(h.temp, h.dew === null ? h.temp - 1 : Math.min(h.temp, h.dew), p);
  const cold = wb !== null && wb <= R.snow;
  const kind: Wetness =
    wb === null
      ? 'rain'
      : nose && (h.temp ?? 9) <= 0.5
        ? 'glaze'
        : cold
          ? nose
            ? 'sleet'
            : 'snow'
          : wb <= R.sleet
            ? 'sleet'
            : 'rain';
  let melts: number | null = null;
  if (kind === 'rain' || kind === 'sleet') {
    let a: { z: number; w: number } | null = null;
    for (const l of levels) {
      if (!isNum(l.temp) || !isNum(l.dew)) continue;
      const w = wetBulb(l.temp, Math.min(l.temp, l.dew), pressureAt(l.z));
      if (a && a.w > R.snow && w <= R.snow) {
        melts = a.z + ((l.z - a.z) * (a.w - R.snow)) / (a.w - w || 1);
        break;
      }
      a = { z: l.z, w };
    }
  }
  const full = decks.filter(d => d.cover > 0.4 && d.level !== 'high');
  const from = Math.min(heap?.lo ?? Infinity, full.length ? full[0].lo : Infinity, h.lift.base ?? Infinity);
  return {
    rate: h.rain,
    kind,
    heavy: h.rain >= R.rainHard,
    melts,
    from: Number.isFinite(from) ? Math.max(from, h.ground + 150) : h.ground + 1500
  };
}

/** Everything one hour of air has to say. */
export function read(h: Hour): Air {
  const levels = column(h);
  const top = h.lift.top;
  const climb = h.lift.climb ?? 0;
  const mixed = top !== null && climb >= R.climbMin ? top : h.ground;
  const all = decks(h, levels, mixed);
  const wetTop = saturated(levels);
  const deep = wetTop !== null && wetTop - h.ground > R.fogDeep;
  const foggy = wetTop !== null && !deep && wetTop - h.ground >= 90 && (h.cover.low ?? h.cover.all ?? 1) > 0.5;
  const fog = foggy ? wetTop : h.sight !== null && h.sight < R.fogSight ? h.ground + 120 : null;
  /* a layer that touches the ground is fog, or rain cloud hanging low, or just damp morning air */
  const rest = all.flatMap(d =>
    d.lo - h.ground >= R.fogBase
      ? [d]
      : foggy
        ? d.hi > wetTop! + 400
          ? [{ ...d, lo: wetTop! + 200 }]
          : []
        : d.hi - h.ground > R.fogDeep
          ? [{ ...d, lo: h.ground + R.lowBase }]
          : []
  );
  const hp0 = heap(h, levels, rest);
  const solid =
    hp0 &&
    hp0.kind !== 'tower' &&
    rest.some(d => d.cover >= R.coverFull && d.lo <= hp0.lo + 250 && d.hi > hp0.lo + 300);
  const hp = solid ? null : hp0;
  /* a broken layer at the height of the cumulus is the cumulus */
  const layers = hp
    ? rest.filter(
        d =>
          d.hi < hp.lo - 100 ||
          d.lo > hp.hi + (hp.kind === 'tower' ? 0 : 100) ||
          (hp.kind !== 'tower' && d.cover >= R.coverFull)
      )
    : rest;
  const warm = levels.filter(l => isNum(l.temp));
  const storm = h.storm;
  /* cold ground, warm nose above it */
  let nose: Band | null = null;
  const floor = warm.find(l => l.temp! <= -0.5 && l.z < h.ground + 1500);
  const above = floor && warm.filter(l => l.z > floor.z && l.z <= floor.z + 3500 && l.temp! > 0.5);
  if (above?.length) nose = { lo: above[0].z, hi: above.at(-1)!.z, k: Math.max(...above.map(l => l.temp!)) };
  let freeze: number | null = null;
  for (let i = 1; i < warm.length; i++)
    if (warm[i - 1].temp! > 0 && warm[i].temp! <= 0)
      freeze = warm[i - 1].z + ((warm[i].z - warm[i - 1].z) * warm[i - 1].temp!) / (warm[i - 1].temp! - warm[i].temp!);
  if (freeze === null && warm.length && warm[0].temp! <= 0) freeze = h.ground;
  const quiet = (storm ?? 0) < 2 && (h.rain ?? 0) < 0.5;
  const still = (a: Level, b: Level) => a.z > mixed + 20 && (lapse(a, b) ?? -9.8) > R.waveLapse;
  const up = (a: Level, b: Level) => (isNum(a.up) && isNum(b.up) ? (a.up + b.up) / 2 : null);
  const windy = (l: Level) => isNum(l.u) && isNum(l.v) && Math.hypot(l.u, l.v) >= R.waveWind;
  const wave = quiet
    ? span(
        levels,
        (a, b) => {
          const w = up(a, b);
          return w !== null && w >= R.waveUp && still(a, b) && windy(b) ? w : null;
        },
        300
      )
    : [];
  const sink = quiet
    ? span(
        levels,
        (a, b) => {
          const w = up(a, b);
          return w !== null && w <= -R.sinkDown && still(a, b) ? -w : null;
        },
        300
      )
    : [];
  const shear = span(
    levels.filter(l => l.z <= mixed + 200),
    (a, b) => {
      if (!isNum(a.u) || !isNum(b.u) || !isNum(a.v) || !isNum(b.v) || b.z - a.z < 40 || a.z < h.ground + 60)
        return null;
      const s = (Math.hypot(b.u - a.u, b.v - a.v) / (b.z - a.z)) * 1000;
      return s >= R.shear ? s : null;
    },
    200
  );
  const cloudAt = (z: number) =>
    layers.some(d => z >= d.lo && z <= d.hi && d.cover > 0.4) || (!!hp && z >= hp.lo && z <= hp.hi);
  const icing = span(
    levels,
    (a, b) => {
      const z = (a.z + b.z) / 2;
      const t = at(levels, 'temp', z);
      const d = at(levels, 'dew', z);
      return t !== null &&
        d !== null &&
        t <= 0 &&
        t >= R.iceCold &&
        liquidRh(t, Math.min(t, d)) >= R.iceRh &&
        cloudAt(z)
        ? 1
        : null;
    },
    100
  );
  const missing = new Set<'wind' | 'gust' | 'cloud' | 'rain' | 'storm' | 'levels' | 'lift'>();
  if (h.u === null || h.v === null) missing.add('wind');
  if (h.gust === null) missing.add('gust');
  if (h.cover.all === null) missing.add('cloud');
  if (h.rain === null) missing.add('rain');
  if (h.storm === null) missing.add('storm');
  if (h.levels.length < 3) missing.add('levels');
  if (h.lift.climb === null) missing.add('lift');
  const reach = levels.at(-1)?.z ?? h.ground;
  const seen = layers.some(d => d.level === 'high');
  /* without a high-cloud field: call it high cloud only when nothing below is damp enough to hide it */
  const damp = levels.some(
    l => l.z < h.bands.mid && isNum(l.temp) && isNum(l.dew) && cloudRh(l.temp, Math.min(l.temp, l.dew)) >= 0.78
  );
  const high =
    h.cover.high ??
    (h.cover.all !== null && h.cover.all >= 0.35 && (h.cover.low ?? 1) < 0.25 && !damp ? h.cover.all : 0);
  return {
    hour: h,
    lids: lids(levels, h.ground, Math.max(mixed, h.ground + 600) + 2500),
    decks: layers,
    heap: hp,
    fog,
    veil: seen && reach > h.bands.mid + 1000 ? 0 : clamp(high),
    freeze,
    nose,
    wet: wetness(h, levels, layers, hp, nose),
    storm,
    wave,
    sink,
    shear,
    icing,
    /* nobody climbs into a closed layer: lift you can use ends under it */
    lift:
      top !== null && climb >= R.climbMin && (storm ?? 0) < 3
        ? {
            top: layers.reduce(
              (t, d) => (d.cover >= R.coverBroken && d.lo > h.ground + 150 && d.lo < t ? d.lo : t),
              top
            ),
            climb,
            blue: !hp0,
            torn: shear.some(b => b.k >= R.shear * 1.6 || b.hi - b.lo > 0.45 * (top - h.ground))
          }
        : null,
    haze: h.sight === null ? 0 : clamp(1 - h.sight / R.haze),
    missing
  };
}

/** Wind at a height: below the lowest level it fades to the 10 m wind. */
export function windAt(h: Hour, z: number): { u: number; v: number; speed: number; from: number } | null {
  const levels = column(h);
  const u = at(levels, 'u', Math.max(z, h.ground + 2));
  const v = at(levels, 'v', Math.max(z, h.ground + 2));
  return u === null || v === null ? null : { u, v, ...polar(u, v) };
}
/** How much the wind changes over a field between two heights, m/s: what a tow line has to cross. */
export function jump(h: Hour, ground: number, low = 50, high = 300): number | null {
  const a = windAt(h, ground + low);
  const b = windAt(h, ground + high);
  return a && b ? Math.hypot(b.u - a.u, b.v - a.v) : null;
}
/** Temperature, dew point and humidity at a height. */
export function airAt(h: Hour, z: number): { temp: number; dew: number | null; rh: number | null } | null {
  const levels = column(h);
  const t = at(levels, 'temp', z);
  const d = at(levels, 'dew', z);
  return t === null ? null : { temp: t, dew: d, rh: d === null ? null : liquidRh(t, Math.min(t, d)) };
}
