/**
 * One hour at one place: a true cut through the ground from the landing, over launch, to the ridge behind,
 * with that hour's weather at its real height. The picture people see first, so it carries the fewest words.
 */
import type { Place } from './hour.ts';
import { solarPosition } from '@av/solar';
import { INK } from './ink.ts';
import { clamp, f, soft, turn } from './math.ts';
import { windAt, type Air } from './read.ts';
import { RULES as R } from './rules.ts';
import type { Limits } from './paint-day.ts';
import { liftInk, liftTone } from './tones.ts';
import { bolt, cloud, fall, flake, flock, fog, layer, lens, rooms, smoke, waves, wisps, type Pt } from './shapes.ts';

export type Mark = 'care' | 'no';
export interface NowFrame {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly limits: Limits;
  /** Numbers the way this pilot reads them. */
  readonly height: (m: number) => string;
  readonly speed: (ms: number) => string;
  /** Checks that failed, so their number wears the colour of the call. */
  readonly marks: {
    readonly wind?: Mark;
    readonly cloud?: Mark;
    readonly lift?: Mark;
    readonly land?: Mark;
    readonly lee?: Mark;
  };
  /** Which directions the launch works in: eight sectors from north, 2 good, 1 possible, 0 no. */
  readonly sectors?: readonly number[];
  readonly guessed?: boolean;
  readonly bare?: boolean;
  /** Wind on launch and on the landing as the host judged them. Left out, they are read from the levels. */
  readonly launchWind?: { readonly speed: number; readonly from: number; readonly gust: number | null };
  readonly landingWind?: { readonly speed: number; readonly from: number };
  /** The host's own dark look: signs need their light colours. */
  readonly night?: boolean;
  /** Extra drawing on top, for example a measured wind. */
  readonly live?: string;
}
export interface NowGeo {
  readonly x: (m: number) => number;
  readonly y: (z: number) => number;
  readonly ground: (x: number) => number;
  readonly line: string;
  readonly launchX: number;
  readonly lo: number;
  readonly hi: number;
}

const line = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';

/** Where things are on paper. Shared with the unrolling day view, so the hill can shrink into its height scale. */
export function nowGeo(place: Place, air: Air, w: number, h: number): NowGeo {
  const deep = -place.front[0][0];
  const back = place.back.at(-1)![0];
  const lx = w * 0.56;
  const all = [...place.front, ...place.back];
  const low = Math.min(...place.front.map(p => p[1]));
  const crest = Math.max(...place.back.map(p => p[1]));
  const tall = h > 200;
  const deck = air.decks.find(d => d.cover > 0.35 && d.level !== 'high');
  const base = deck ? deck.lo : (air.heap?.lo ?? null);
  let hi = Math.max(crest + 90, place.launch + 380);
  if (base !== null && base < hi + (tall ? 2500 : 900)) hi = Math.max(hi, base + (tall ? 420 : 130));
  if (tall && air.lift) hi = Math.max(hi, air.lift.top + 260);
  /* launch never sits lower than 40 % of the picture: there must be sky to look at and ground to stand on */
  const l0 = low - (hi - low) * 0.09;
  const part = tall ? 0.3 : 0.4;
  hi = Math.max(hi, (place.launch - part * l0) / (1 - part));
  const lo = low - (hi - low) * 0.09;
  const x = (m: number) => (m <= 0 ? lx + (m / deep) * lx : lx + (m / back) * (w - lx));
  const y = (z: number) => h - 8 - ((z - lo) / (hi - lo)) * (h - 20);
  const pts = all.map(([m, z]): Pt => [x(m), y(z)]);
  const ground = (px: number) => {
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1][0] < px) i++;
    const a = pts[i];
    const b = pts[i + 1];
    return a[1] + (b[1] - a[1]) * clamp((px - a[0]) / (b[0] - a[0] || 1));
  };
  return {
    x,
    y,
    ground,
    line: pts.map((p, i) => (i ? 'L' : 'M') + f(p[0]) + ' ' + f(p[1])).join(''),
    launchX: lx,
    lo,
    hi
  };
}

/** Windsock: hangs when calm, stands out in wind. Every pilot reads it without a key. */
export function sock(x: number, y: number, speed: number, dir: 1 | -1, z = 1, live = false): string {
  const droop = 82 - 74 * clamp((speed * 3.6 - 4) / 22);
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${f(dir * z)} ${f(z)}) rotate(${f(droop)})"><path d="M1.5 -4.5l19 2.3v4.4l-19 2.3z" fill="${live ? INK.ink : INK.time}"/><path d="M8 -3.7v7.4M14 -3v6" stroke="${INK.white}" stroke-width="2"/></g>`;
}

/** Small compass: green where the launch works, arrow where the wind goes. */
export function rose(
  sectors: readonly number[],
  wind: { speed: number; from: number } | null,
  cx: number,
  cy: number,
  r: number,
  night: boolean,
  guessed = false
): string {
  const at = (a: number, q: number) => `${f(cx + Math.sin(a / 57.29578) * q)} ${f(cy - Math.cos(a / 57.29578) * q)}`;
  const ink = night ? INK.white : INK.ink;
  let g = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${night ? 'rgba(11,24,38,.45)' : INK.paper}" fill-opacity=".85"/>`;
  sectors.forEach((k, i) => {
    if (k)
      g += `<path d="M${at(i * 45 - 20, r)}A${r} ${r} 0 0 1 ${at(i * 45 + 20, r)}" fill="none" stroke="${night ? INK.okNight : INK.ok}" stroke-width="4.5" stroke-opacity="${k === 2 ? 1 : 0.38}"${guessed ? ' stroke-dasharray="2.5 2.5"' : ''}/>`;
  });
  if (!wind)
    return (
      g + `<path d="M${cx - 4} ${cy - 4}l8 8m0 -8l-8 8" ${line} stroke="${ink}" stroke-width="2" stroke-opacity=".5"/>`
    );
  return (
    g +
    (wind.speed < 0.85
      ? `<circle cx="${cx}" cy="${cy}" r="3.5" fill="none" stroke="${ink}" stroke-width="2.2"/>`
      : `<g transform="translate(${cx} ${cy}) rotate(${Math.round(wind.from + 180)})"><path d="M0 ${r - 8}V${8 - r}M-5.5 ${14 - r}L0 ${7.5 - r} 5.5 ${14 - r}" ${line} stroke="${ink}" stroke-width="2.5"/></g>`)
  );
}

export function paintNow(air: Air, place: Place, F: NowFrame): string {
  const { w: W, h: H, id, marks } = F;
  const G = nowGeo(place, air, W, H);
  const { y, ground, launchX: lx } = G;
  const h = air.hour;
  const ly = y(place.launch);
  const tall = H > 200;
  const light = solarPosition(place.lat, place.lon, h.at).elevationDeg;
  const night = light < -5;
  const dusk = !night && light < 7;
  const storm = (air.storm ?? 0) >= 2 && !(air.storm === 1);
  const dark = night || storm;
  const ink = dark ? INK.white : INK.ink;
  const paper = dark ? INK.nightLow : INK.skyLow;
  const low = air.decks.filter(d => d.level !== 'high' && d.hi > G.lo);
  const inCloud =
    low.some(d => d.cover > 0.5 && place.launch > d.lo - 25 && place.launch < d.hi) ||
    (air.fog !== null && place.launch < air.fog);
  const grey = low.reduce((m, d) => Math.max(m, d.cover), 0) > 0.8;
  /* a number never leaves the picture, however long it is in feet */
  const num = (
    at: number,
    py: number,
    t: string,
    o: { mark?: Mark; anchor?: 'start' | 'middle' | 'end'; size?: number; col?: string } = {}
  ): string => {
    const z = o.size ?? 17;
    const a = o.anchor ?? 'start';
    const wide = t.length * z * 0.6 + 10;
    const from = a === 'middle' ? at - wide / 2 : a === 'end' ? at - wide : at;
    const x0 = clamp(from, 2, Math.max(2, W - 2 - wide));
    const px = at + x0 - from;
    return o.mark
      ? `<rect x="${f(x0)}" y="${f(py - z * 0.98)}" width="${f(wide)}" height="${f(z * 1.3)}" rx="${o.mark === 'no' ? 3 : 7}" fill="${o.mark === 'no' ? INK.no : INK.careFill}"/><text x="${f(x0 + wide / 2)}" y="${f(py)}" font-size="${z}" font-weight="760" fill="${o.mark === 'no' ? INK.white : INK.deep}" text-anchor="middle">${t}</text>`
      : `<text x="${f(px)}" y="${f(py)}" font-size="${z}" font-weight="740" fill="${o.col ?? ink}" text-anchor="${a}" letter-spacing="-.2" stroke="${o.col === INK.white ? INK.textHalo : paper}" stroke-width="3.5" stroke-opacity=".6" paint-order="stroke" stroke-linejoin="round">${t}</text>`;
  };
  const top0 = night ? INK.night : storm ? INK.stormTop : grey ? INK.greyDay : INK.skyTop;
  const top1 = night ? INK.nightLow : storm ? INK.stormLow : dusk ? INK.dusk : grey ? INK.fogLow : INK.skyLow;
  let g = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${top0}"/><stop offset="1" stop-color="${top1}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`;
  if (night)
    g += [
      [70, 22],
      [104, 50],
      [150, 16],
      [226, 34],
      [300, 18],
      [352, 44]
    ]
      .map(([a, b]) => `<circle cx="${(a * W) / 390}" cy="${b}" r="1.3" fill="${INK.white}" fill-opacity=".8"/>`)
      .join('');
  /* far ridges: how much of them is left is how far you can see */
  if (!dark && !grey) {
    const far = H * 0.62;
    const see = 1 - clamp(air.haze * 1.3);
    if (see > 0.05)
      g += `<path d="M0 ${f(far + 12)}l${f(W * 0.09)} -13 ${f(W * 0.05)} 7 ${f(W * 0.08)} -17 ${f(W * 0.07)} 13 ${f(W * 0.09)} -9 ${f(W * 0.09)} 15 ${f(W * 0.12)} -19 ${f(W * 0.1)} 11 ${f(W * 0.1)} -14 ${f(W * 0.21)} 16V${H}H0z" fill="${INK.far}" fill-opacity="${f(0.26 * see)}"/>`;
  }
  if (air.veil > 0.3 && !storm) g += wisps(W * 0.24, W, 5, tall ? 26 : 15, air.veil);

  /* the wind on launch decides where everything else may write */
  const own = F.launchWind ?? (h.u === null || h.v === null ? null : windAt(h, place.launch));
  const onto = own && place.faces !== null ? turn(own.from, place.faces) < 90 : true;
  const sp = own?.speed ?? 0;
  const given = F.launchWind ? F.launchWind.gust : h.gust;
  const gust = given === null ? null : Math.max(given, sp);
  const said = F.speed(sp);
  const gusts = gust === null ? '?' : gust - sp < 0.7 ? '' : F.speed(gust);
  const wide = said.length * 11.6 + gusts.length * 8.6 + 5;
  const reach = clamp(20 + sp * 3.6, 24, 48);
  const right0 = onto ? -1 : lx + 8;
  const right1 = onto ? -1 : lx + 26 + reach + wide;

  /* high up: wave */
  const wave = air.wave[0];
  if (wave && !storm) {
    const leeward = marks.lee === 'no';
    const top = Math.max(6, y(Math.min(wave.hi, G.hi)));
    const b = Math.max(top + 26, Math.min(ly - 34, y(wave.lo)));
    g +=
      (leeward && !tall ? '' : waves(W * 0.3, W, top, b, clamp(wave.k / 2.5))) +
      lens(W * 0.8, top + 16, tall ? 62 : 48);
  }
  /* lids */
  const lids = air.lids.filter(l => l.lo < G.hi && !storm);
  for (const [n, l] of lids.entries()) {
    const at = l.onGround ? l.hi : l.lo;
    const py = clamp(y(at), 9, H - 12);
    const k = clamp(l.gain / 4, 0.25, 1);
    const hazy = l.onGround ? H - py + 4 : tall ? 34 : 20;
    g += `<defs><linearGradient id="${id}q${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${l.onGround ? INK.coldPool : INK.smoke}" stop-opacity="${f(0.2 + 0.3 * k)}"/><stop offset="1" stop-color="${l.onGround ? INK.coldPool : INK.smoke}" stop-opacity="${l.onGround ? 0.12 : 0}"/></linearGradient><linearGradient id="${id}g${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.lidFill}" stop-opacity="0"/><stop offset="1" stop-color="${INK.lidFill}" stop-opacity="${f(0.4 + 0.4 * k)}"/></linearGradient></defs><rect y="${f(py)}" width="${W}" height="${f(hazy)}" fill="url(#${id}q${n})"/><rect y="${f(py - 12)}" width="${W}" height="12" fill="url(#${id}g${n})"/><path d="M0 ${f(py)}H${W}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.8 * k)}"/>`;
  }

  /* heights are written last, over every line and cloud */
  let words = '';

  /* cumulus on its base, right of launch, clear of the numbers */
  const heap = air.heap;
  if (heap && heap.kind !== 'tower' && !storm) {
    const raw = y(heap.lo);
    const b = tall ? raw : Math.max(raw, 15);
    if (b < ly + 40) {
      const n = Math.round(clamp(heap.cover * 9, 1, 5));
      const deep = clamp(b - y(heap.hi), 0, tall ? 70 : b);
      for (let i = 0; i < n; i++) {
        const z = [1, 0.82, 0.66, 0.55, 0.6][i];
        const cw = 52 * z * (tall ? 1.25 : 1);
        g += cloud(W * [0.8, 0.61, 0.965, 0.7, 0.9][i], b, cw, Math.max(24 * z, deep * z), {
          grey: heap.kind === 'spread' && heap.cover > 0.8,
          seed: i
        });
      }
      if (heap.suck && tall)
        g += `<path d="M${f(W * 0.8 - 11)} ${f(b + 19)}q8 -4 9 -14M${f(W * 0.8 + 11)} ${f(b + 19)}q-8 -4 -9 -14M${f(W * 0.8 - 7)} ${f(b + 10)}l5 -5.5 2 7M${f(W * 0.8 + 7)} ${f(b + 10)}l-5 -5.5 -2 7" ${line} stroke="${liftInk(air.lift?.climb ?? 2, dark || !!F.night)}" stroke-width="2.4"/>`;
      if (!F.bare && marks.lee !== 'no' && !low.some(d => d.cover > 0.35 && d.lo < heap.lo)) {
        const yt = b + 15;
        const free = (px: number) =>
          (px + 24 < right0 || px - 24 > right1 || Math.abs(yt - (ly - 14)) > 24) &&
          [-20, 0, 20].every(q => ground(Math.min(W, px + q)) > yt + 5);
        const spot = [0.8, 0.92, 0.7].map(k => W * k).find(free);
        const below = Math.max(yt, ground(W * 0.86) + 17);
        words += spot
          ? num(spot, yt, F.height(heap.lo), { mark: marks.cloud, anchor: 'middle', size: 14 })
          : below < H - 5
            ? num(W * 0.86, below, F.height(heap.lo), { anchor: 'middle', size: 14, col: INK.white })
            : '';
      }
    }
  }

  /* rising air: one arrow for every m/s, under the height it reaches */
  if (air.lift && !storm && !inCloud) {
    const top = Math.max(24, y(air.lift.top));
    const beside =
      F.sectors && !F.bare && top < 74
        ? 86
        : 30; /* on a narrow picture the number stays clear of the dial in the corner */
    const x0 = Math.max(beside, lx - (tall ? 118 : 122));
    const room = Math.max(1, Math.floor((Math.min(ground(x0) - 8, H - 30) - top) / 12));
    const ax = Math.max(Math.min(beside, 70), Math.min(x0, lx - 106));
    const n = Math.min(Math.max(1, Math.round(air.lift.climb)), room);
    const tone = air.lift.climb < 1.6 ? INK.liftWeak : liftTone(air.lift.climb);
    let d = '';
    for (let i = 0; i < n; i++)
      d += `M${f(ax - 7.5 + (air.lift.torn ? (i % 2 ? 3 : -3) : 0))} ${f(top + 13 + i * 12)}l7.5 -6.5 7.5 6.5`;
    g += `<path d="${d}" ${line} stroke="${tone}" stroke-width="3.4"${air.lift.torn ? ' stroke-dasharray="5 5"' : ''}/>`;
    /* no room beside the wind of the launch: one line higher */
    const crowded = x0 > lx - 112 && Math.abs(top - 3 - (ly - 14)) < 21;
    if (!F.bare && marks.wind !== 'no')
      words += num(x0, Math.max(14, crowded ? ly - 36 : top - 3), F.height(air.lift.top), {
        mark: marks.lift,
        anchor: 'middle',
        size: 14,
        col: liftInk(air.lift.climb, dark || !!F.night)
      });
  }

  g += `<path d="${G.line}L${W} ${H}L0 ${H}Z" fill="${INK.hill}"/><path d="${G.line}" fill="none" stroke="${INK.hillEdge}" stroke-width="1.5" stroke-linejoin="round" stroke-opacity=".55"/>`;

  /* layers in front: a deck you are under, in, or above */
  low.forEach((d, n) => {
    if (storm) return;
    const t = y(Math.min(d.hi, G.hi + 400));
    const b = y(d.lo);
    if (b < -4) return;
    if (d.level === 'mid' && wave) return;
    if (d.cover >= R.coverFull)
      g += `<g opacity="${f(0.55 + 0.42 * d.cover)}">${layer(
        [
          [-8, Math.max(-9, t)],
          [W / 2, Math.max(-9, t)],
          [W + 8, Math.max(-9, t)]
        ],
        [
          [-8, b],
          [W / 2, b],
          [W + 8, b]
        ],
        { id: `${id}d${n}`, bump: 30, dark: 0.5 }
      )}</g>`;
    else
      g += flock(
        W * 0.2,
        W + 20,
        () => Math.max(2, t),
        () => Math.max(16, b),
        d.cover,
        { size: tall ? 56 : 46, seed: n * 5 }
      );
    if (!F.bare && n === 0 && d.cover > 0.35)
      words += num(W - 14, Math.min(H - 8, Math.max(20, b - 9)), F.height(d.lo), {
        mark: marks.cloud,
        anchor: 'end',
        size: 15,
        col: d.cover >= R.coverFull ? INK.white : ink
      });
  });
  if (air.fog !== null && !low.some(d => d.cover > 0.8 && d.lo < air.fog! + 250)) {
    const t = y(air.fog);
    g += fog(
      [
        [-6, t],
        [W * 0.33, t + 1],
        [W * 0.66, t - 1],
        [W + 6, t]
      ],
      H + 2,
      `${id}f`
    );
    if (!F.bare)
      words += num(W - 14, Math.max(16, t - 6), F.height(air.fog), { anchor: 'end', size: 14, mark: marks.cloud });
  }
  if (storm) {
    g += `<path d="M-6 -6H${W + 6}V22c-16 14-34 12-48 3-14 16-44 15-58 0-18 18-52 16-66-1-16 20-56 22-72 2-18 17-50 15-62-2-16 12-40 12-52 0-14 9-26 8-38 3z" fill="${INK.tower}"/>${bolt(W * (onto ? 0.79 : 0.27), 50, 3.2)}`;
  } else if (air.storm === 1) g += bolt(W * 0.9, 24, 1.9, true);
  if (air.wet || storm) {
    const melt = air.wet?.melts ? y(air.wet.melts) : null;
    g += fall(8, W + 10, 28, H - 4, {
      kind: air.wet?.kind ?? 'rain',
      rate: air.wet?.rate ?? 3,
      melt,
      light: storm,
      gap: 15
    });
  }

  /* freezing height, only where it is in the picture */
  if (air.freeze !== null && air.freeze < G.hi - 40) {
    const cold = air.freeze <= (place.landing ?? place.launch) + 80;
    const py = cold ? H - 14 : y(air.freeze);
    g +=
      (cold
        ? ''
        : `<path d="M0 ${f(py)}H${W - 24}" stroke="${dark ? INK.iceNight : INK.ice}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>`) +
      flake(W - 13, cold ? 14 : py, 6.5, dark ? INK.iceNight : INK.ice);
  }
  g += rooms(place.airspace, y, W, G.lo, G.hi) + words;

  /* valley: smoke says inversion, flag says landing */
  const deep = -place.front[0][0];
  const landM =
    place.landing === null
      ? null
      : place.front.reduce(
          (a, b) => (Math.abs(b[1] - place.landing!) < Math.abs(a[1] - place.landing!) && b[0] < -deep * 0.3 ? b : a),
          place.front[Math.floor(place.front.length * 0.18)]
        )[0];
  const landX = landM === null ? 0 : clamp(lx * 0.18, 30, 60);
  const landY = ground(landX);
  const floor = lids.find(l => l.onGround);
  if (floor && air.fog === null && !dark && landM !== null && y(floor.hi) < landY - 22)
    g += smoke(landX + 46, ground(landX + 46) + 1, y(floor.hi), 0);
  if (landM !== null) {
    const v = F.landingWind ?? windAt(h, place.landing! + 40);
    g += `<path d="M${f(landX)} ${f(landY)}v-17l11 3.5-11 4.5" stroke="${ink}" stroke-width="2" fill="${marks.land ? INK.careFill : INK.white}" stroke-linejoin="round"/>`;
    if (v && v.speed > 0.8 && !F.bare) {
      const px = landX + 9;
      const py = landY - 29;
      g +=
        `<g transform="translate(${f(px - 4)} ${f(py + 2)}) rotate(${Math.round(v.from + 180)})"><path d="M0 8V-8M-5.5 -2.5L0 -8.5 5.5 -2.5" ${line} stroke="${ink}" stroke-width="2.3"/></g>` +
        num(px + (marks.land ? 6 : 9), py + 8, F.speed(v.speed), { mark: marks.land, size: 16 });
    }
  }

  /* launch: sock, arrow, wind and gust */
  g += `<path d="M${f(lx)} ${f(ly)}v-34" stroke="${ink}" stroke-width="2.8" stroke-linecap="round"${inCloud ? ' stroke-dasharray="3.5 3.5"' : ''}/>${inCloud || !own ? '' : sock(lx, ly - 32, sp, onto ? 1 : -1)}`;
  if (!inCloud && own && !F.bare && marks.lee !== 'no') {
    const d = onto ? -1 : 1;
    const wa = said.length * 11.6;
    const tot = wide;
    const bad = marks.wind;
    const edge = air.lift && !storm && bad !== 'no' ? lx - 122 + F.height(air.lift.top).length * 4.3 + 7 : 6;
    const kmh = sp * 3.6;
    const len = onto ? Math.min(reach, Math.max(13, lx - 20 - tot - (bad ? 7 : 1) - edge)) : reach;
    const x1 = lx + d * 13;
    const x0 = x1 + d * len;
    const col = onto || !bad ? ink : bad === 'no' ? INK.noText : INK.careText;
    let py = ly - 17;
    if (!onto) {
      for (let q = 13; q < 26 + len + tot; q += 7) py = Math.min(py, ground(lx + q) - 15);
      py = Math.max(15, py);
    }
    if (sp > 0.8)
      g += `<path d="M${f(x0)} ${f(py)}H${f(x1)}M${f(x1 + d * 9)} ${f(py - 8)}l${-d * 9} 8 ${d * 9} 8" ${line} stroke="${col}" stroke-width="${f(clamp(2.6 + kmh * 0.07, 2.6, 5))}"/>`;
    const xt = sp > 0.8 ? x0 + d * 7 : lx - 15;
    const xl = onto || sp <= 0.8 ? xt - tot : xt;
    const halo = bad
      ? ''
      : ` stroke="${paper}" stroke-width="3.5" stroke-opacity=".6" paint-order="stroke" stroke-linejoin="round"`;
    const tc = bad ? (bad === 'no' ? INK.white : INK.deep) : ink;
    if (bad)
      g += `<rect x="${f(xl - 6)}" y="${f(py - 13)}" width="${f(tot + 12)}" height="25" rx="${bad === 'no' ? 4 : 9}" fill="${bad === 'no' ? INK.no : INK.careFill}"/>`;
    g += `<text x="${f(xl)}" y="${f(py + 6.5)}" font-size="19" font-weight="780"${halo} fill="${tc}">${said}</text><text x="${f(xl + wa + 4)}" y="${f(py + 6.5)}" font-size="14" font-weight="680"${halo} fill="${tc}">${gusts}</text>`;
  } else if (!own && !F.bare && marks.lee !== 'no') g += num(lx - 14, ly - 12, '?', { anchor: 'end', size: 19 });
  g += `<circle cx="${f(lx)}" cy="${f(ly)}" r="5" fill="${INK.white}" stroke="${INK.deep}" stroke-width="2.4"/>`;
  if (marks.lee === 'no' && !storm && !inCloud) {
    const ax = lx + 24;
    const ay = ly - 17;
    const y0 = Math.max(14, Math.min(y(Math.max(...place.back.map(p => p[1]))), ly) - 40);
    const mx = lx + 78;
    const up = windAt(h, place.launch + 750);
    g +=
      `<path d="M${W + 4} ${f(y0)}C${f(W - 40)} ${f(y0 - 4)} ${f(mx + 24)} ${f(y0 - 2)} ${f(mx)} ${f((y0 + ay) / 2 - 4)}S${f(ax + 16)} ${f(ay - 9)} ${f(ax)} ${f(ay)}M${f(ax + 3)} ${f(ay - 15)}L${f(ax)} ${f(ay)}l15 1" stroke="${INK.noText}" stroke-width="4.6" ${line}/>` +
      (up && !F.bare ? num(W - 14, y0 + 24, F.speed(up.speed), { mark: 'no', anchor: 'end', size: 16 }) : '');
  }
  if (air.haze > 0.3 && !dark)
    g += `<rect width="${W}" height="${H}" fill="${INK.haze}" fill-opacity="${f(0.45 * soft(0.3, 1, air.haze))}"/>`;
  if (F.sectors && !F.bare) g += rose(F.sectors, own, 27, 27, 19, dark, F.guessed);
  if (F.live) g += F.live;
  return g;
}
