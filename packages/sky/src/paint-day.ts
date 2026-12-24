/**
 * One day of sky: hours to the right, height up. The host owns the frame (where an hour and a height are on paper),
 * so the same code paints a full screen, a card, one of seven week columns and every step of a zoom between them.
 */
import { solarPosition } from '@av/solar';
import { INK } from './ink.ts';
import { area } from './contour.ts';
import type { Day, Kind, Thing } from './day.ts';
import type { Place } from './hour.ts';
import { clamp, f, mix, soft } from './math.ts';
import { windAt } from './read.ts';
import { RULES as R } from './rules.ts';
import {
  arrow,
  barb,
  bolt,
  cloud,
  fall,
  flake,
  flock,
  fog,
  hatch,
  layer,
  lens,
  sinking,
  smooth,
  tower,
  waves,
  wisps,
  type Pt
} from './shapes.ts';
import { liftTone } from './tones.ts';

export interface Limits {
  /** m/s, what this pilot allows on launch, in gusts, and on the landing field */ readonly wind: number;
  readonly gust: number;
  readonly land: number;
}
export interface Frame {
  readonly id: string;
  readonly x: (hour: number) => number;
  readonly y: (height: number) => number;
  /** First and last hour drawn (edges, not middles), and the heights at the bottom and top of the paper. */
  readonly from: number;
  readonly to: number;
  readonly lo: number;
  readonly hi: number;
  readonly floor: number;
  /** 0 a week column, 1 a small card, 2 the full picture. */
  readonly detail: 0 | 1 | 2;
  readonly limits: Limits;
  /** Wind on the landing field for each hour of the day, m/s: valleys have a wind of their own. */
  readonly valley?: readonly (number | null)[];
}

export function paintDay(day: Day, place: Place, F: Frame): string {
  const { x, y, id } = F;
  const airs = day.airs;
  const big = F.detail === 2;
  const small = F.detail === 0;
  if (!airs.length) return '';
  const step = airs.length > 1 ? Math.min(3, airs[1].hour.hour - airs[0].hour.hour) : 1;
  const half = step / 2;
  const left = x(F.from);
  const right = x(F.to);
  const wide = right - left;
  const top = -4;
  const hourW = Math.abs(x(1) - x(0));
  const inX = (v: number) => clamp(v, left, right);
  const start = (t: Thing) => inX(x(t.hours[0] - half));
  const end = (t: Thing) => inX(x(t.hours.at(-1)! + half));
  const all = (kind: Kind) =>
    day.things.filter(t => t.kind === kind && t.hours.at(-1)! + half > F.from && t.hours[0] - half < F.to);
  /** A line of points through a thing's hours, carried out to its edges. */
  const along = (t: Thing, z: readonly number[]): Pt[] => {
    const p: Pt[] = t.hours.map((h, i) => [inX(x(h)), y(z[i])]);
    p.unshift([start(t), p[0][1]]);
    p.push([end(t), p.at(-1)![1]]);
    return p;
  };
  let g = '';

  /* 1. light: dawn, dusk, night, and grey under thick cloud */
  const stops = (tone: (h: number) => [string, number]) => {
    let s = '';
    const n = small ? 10 : 24;
    for (let i = 0; i <= n; i++) {
      const h = mix(F.from, F.to, i / n);
      const [c, o] = tone(h);
      s += `<stop offset="${f((i / n) * 100)}%" stop-color="${c}" stop-opacity="${f(o * 100)}%"/>`;
    }
    return s;
  };
  const day0 = airs[0].hour.at - airs[0].hour.hour * 3600000;
  const high = (h: number) => solarPosition(place.lat, place.lon, day0 + h * 3600000).elevationDeg;
  const shade = airs.map(a =>
    (a.storm ?? 0) >= 2
      ? 0.55
      : clamp(
          0.42 * a.decks.reduce((m, d) => Math.max(m, d.cover * clamp((d.hi - d.lo) / 900, 0.25, 1)), 0) +
            0.14 * a.veil +
            (a.wet ? 0.15 : 0),
          0,
          0.5
        )
  );
  const gloom = (h: number) => {
    let i = 0;
    while (i < airs.length - 2 && airs[i + 1].hour.hour < h) i++;
    const j = Math.min(airs.length - 1, i + 1);
    return mix(shade[i], shade[j], soft(airs[i].hour.hour, airs[j].hour.hour, h));
  };
  g += `<defs><linearGradient id="${id}a" gradientUnits="userSpaceOnUse" x1="${f(left)}" x2="${f(right)}" y1="0" y2="0">${stops(
    h => {
      const e = high(h);
      return e < -3
        ? [e < -10 ? INK.nightDeep : INK.nightSoft, 0.34 + 0.36 * soft(-3, -14, e)]
        : e < 9
          ? [INK.dawn, 0.36 * (1 - soft(-3, 9, e))]
          : [INK.dawn, 0];
    }
  )}</linearGradient><linearGradient id="${id}b" gradientUnits="userSpaceOnUse" x1="${f(left)}" x2="${f(right)}" y1="0" y2="0">${stops(h => [INK.gloom, gloom(h)])}</linearGradient></defs>`;
  g += `<rect x="${f(left)}" y="${top}" width="${f(wide)}" height="${f(F.floor + 8)}" fill="url(#${id}a)"/><rect x="${f(left)}" y="${top}" width="${f(wide)}" height="${f(F.floor + 8)}" fill="url(#${id}b)"/>`;

  /* 2. high up: thin cloud, wave, sinking air */
  for (const t of all('veil')) g += wisps(start(t), end(t), small ? 3 : 6, small ? 10 : 22, clamp(Math.max(...t.k)));
  /** the top of the lift in these hours: sinking air is drawn above it */
  const lifted = (hours: readonly number[]): number[] =>
    airs.filter(a => a.lift && hours.includes(a.hour.hour)).map(a => a.lift!.top + 120);
  const field = (key: 'wave', level: number) =>
    area(
      (i, j) => {
        const z = mix(F.lo, F.hi, j / 20);
        return airs[i][key].reduce(
          (m, b) =>
            z >= b.lo && z <= b.hi
              ? Math.max(m, b.k * Math.min(1, (z - b.lo) / 200 + 0.35, (b.hi - z) / 200 + 0.35))
              : m,
          0
        );
      },
      airs.length,
      21,
      i => inX(x(airs[i].hour.hour)),
      j => y(mix(F.lo, F.hi, j / 20)),
      level
    );
  {
    const list = all('wave').filter(t => t.lo.some(z => z < F.hi));
    const d = list.length ? field('wave', R.waveUp) : '';
    if (d)
      g += `<defs><clipPath id="${id}w"><path d="${d}"/></clipPath></defs><path d="${d}" fill="${INK.wave}" fill-opacity=".08"/>${small ? '' : `<g clip-path="url(#${id}w)">${waves(left, right, Math.max(0, y(F.hi)), y(Math.min(...list.flatMap(t => t.lo))), clamp(Math.max(...list.flatMap(t => t.k)) / 2.5))}</g>`}`;
  }
  if (big)
    for (const t of all('sink'))
      if (t.hours.length > 1) {
        const m = t.hours.length >> 1;
        const y0 = Math.max(10, y(Math.min(F.hi, t.hi[m])));
        const y1 = y(Math.max(t.lo[m], ...lifted(t.hours)));
        if (y1 - y0 > 24)
          g += sinking(start(t), end(t), y0, Math.min(y1, y0 + 60), clamp(Math.max(...t.k) - R.sinkDown));
      }

  /* 3. wind over the limits, wherever it is: high up, in the valley, or in between */
  const nx = airs.length * 2 - 1;
  const ny = small ? 14 : 24;
  const grid: (number | null)[][] = airs.map(a =>
    Array.from({ length: ny }, (_, j) => {
      const z = mix(F.lo + 20, F.hi, j / (ny - 1));
      const w = windAt(a.hour, Math.max(z, a.hour.ground + 10));
      return w
        ? w.speed /
            (place.landing !== null && z < place.landing + 300 && z < place.launch - 80 ? F.limits.land : F.limits.wind)
        : null;
    })
  );
  const windy = (i: number, j: number) => {
    const a = grid[i >> 1][j];
    const b = grid[Math.min(airs.length - 1, (i + 1) >> 1)][j];
    return a === null || b === null ? NaN : (a + b) / 2;
  };
  const gx = (i: number) =>
    i === 0
      ? left - 9
      : i === nx - 1
        ? right + 9
        : inX(x(mix(airs[i >> 1].hour.hour, airs[Math.min(airs.length - 1, (i + 1) >> 1)].hour.hour, 0.5)));
  const gy = (j: number) => (j === ny - 1 ? top - 2 : j === 0 ? F.floor + 2 : y(mix(F.lo + 20, F.hi, j / (ny - 1))));
  let limitLine = '';
  for (const [level, col, name] of [
    [R.over, INK.care, 'c'],
    [R.farOver, INK.no, 'n']
  ] as const) {
    const d = area(windy, nx, ny, gx, gy, level);
    if (!d) continue;
    g += `<defs><pattern id="${id}${name}" width="${small ? 5 : 7}" height="${small ? 5 : 7}" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><path d="M0 0H9" stroke="${col}" stroke-width="${name === 'c' ? 0.9 : 1.2}" stroke-opacity="${name === 'c' ? 0.42 : 0.55}"/></pattern></defs>`;
    limitLine += `<path d="${d}" fill="url(#${id}${name})" stroke="${col}" stroke-width="${small ? 1.1 : 1.7}" stroke-linejoin="round"/>`;
  }

  /* 4. lift: a mountain of rising air, darker where it is stronger */
  const lifts = all('lift');
  if (lifts.length) {
    g += `<defs><linearGradient id="${id}l" gradientUnits="userSpaceOnUse" x1="${f(left)}" x2="${f(right)}" y1="0" y2="0">${airs.map(a => `<stop offset="${f(((inX(x(a.hour.hour)) - left) / (wide || 1)) * 100)}%" stop-color="${liftTone(a.hour.lift.climb ?? 0)}"/>`).join('')}</linearGradient></defs>`;
    for (const t of lifts) {
      const p: Pt[] = [
        [start(t), F.floor],
        ...t.hours.map((h, i): Pt => [inX(x(h)), y(mix(t.lo[i], t.hi[i], soft(0.15, 0.7, t.k[i])))]),
        [end(t), F.floor]
      ];
      const d = `M${f(p[0][0])} ${f(p[0][1])}${smooth(p)}`;
      g += `<path d="${d}Z" fill="url(#${id}l)" fill-opacity=".93"/>`;
      if (!small) g += `<path d="${d}" fill="none" stroke="${INK.liftEdge}" stroke-width="1.4" stroke-opacity=".45"/>`;
      const peak = t.hi.indexOf(Math.max(...t.hi));
      if (big && t.hi[peak] > F.hi)
        g += `<path d="M${f(inX(x(t.hours[peak])) - 7)} 12l7 -7 7 7" fill="none" stroke="${INK.white}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  }

  /* the valley wind sits on the floor, as high as it is too strong */
  if (F.valley) {
    let run: Pt[] = [];
    const lim = F.limits.land;
    const flush = () => {
      if (run.length) {
        const a = run[0];
        const b = run.at(-1)!;
        const w = hourW * step * 0.5;
        const p: Pt[] = [[a[0] - w, F.floor], ...run, [b[0] + w, F.floor]];
        const no = run.some(q => F.floor - q[1] > (small ? 9 : 34));
        const col = no ? INK.no : INK.care;
        const m = (a[0] + b[0]) / 2;
        limitLine += `<defs><pattern id="${id}v" width="${small ? 5 : 7}" height="${small ? 5 : 7}" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="9" height="9" fill="${INK.carePale}" fill-opacity=".82"/><path d="M0 0H9" stroke="${col}" stroke-width="1.1" stroke-opacity=".5"/></pattern></defs><path d="M${f(p[0][0])} ${f(p[0][1])}${smooth(p)}Z" fill="url(#${id}v)" stroke="${col}" stroke-width="${small ? 1.1 : 1.7}"/>${small ? '' : `<path d="M${f(m - 5)} ${f(F.floor - 3)}v-15l11 3.5-11 4.5" fill="${INK.careFill}" stroke="${INK.deep}" stroke-width="1.8" stroke-linejoin="round"/>`}`;
      }
      run = [];
    };
    F.valley.forEach((v, i) => {
      const h = airs[i]?.hour.hour;
      if (v === null || h === undefined || v <= lim * 1.02) {
        flush();
        return;
      }
      const over = clamp((v / lim - 1) * 1.6, 0.12, 1);
      run.push([inX(x(h)), F.floor - (small ? 5 + 9 * over : 20 + 34 * over)]);
    });
    flush();
  }
  g += limitLine;

  /* haze: the air you look through, from the ground to where it is held */
  all('haze').forEach((t, n) => {
    const p = along(t, t.hi);
    const k = Math.max(...t.k);
    g += `<defs><linearGradient id="${id}z${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.dust}" stop-opacity="0"/><stop offset=".35" stop-color="${INK.dust}" stop-opacity="${f(0.6 * k)}"/><stop offset="1" stop-color="${INK.dust}" stop-opacity="${f(0.8 * k)}"/></linearGradient></defs><path d="M${f(p[0][0])} ${f(F.floor + 2)}L${f(p[0][0])} ${f(p[0][1])}${smooth(p)}L${f(p.at(-1)![0])} ${f(F.floor + 2)}Z" fill="url(#${id}z${n})"/>`;
  });

  /* 5. lids: a line that stops the air. Warm glow above it, cold and hazy air below it */
  all('lid').forEach((t, n) => {
    if (t.lo.every(z => z > F.hi)) return;
    const k = clamp(((t.fact.gain as number) ?? 1) / 4, 0.25, 1);
    const onGround = t.lo.every(z => y(z) > F.floor - 6);
    const edge = along(t, onGround ? t.hi : t.lo);
    const over = onGround
      ? edge.map(([px, py]): Pt => [px, py - (small ? 5 : 15)])
      : along(t, t.hi).map(([px, py], i): Pt => [px, Math.min(py, edge[i][1] - (small ? 4 : 9))]);
    const under = edge.map(([px, py]): Pt => [px, onGround ? F.floor + 2 : Math.min(F.floor, py + (small ? 7 : 24))]);
    const ys = (p: readonly Pt[], q: typeof Math.min) => q(...p.map(v => v[1]));
    const shape = (p: readonly Pt[], q: readonly Pt[]) => {
      const r = [...q].reverse();
      return `M${f(p[0][0])} ${f(p[0][1])}${smooth(p)}L${f(r[0][0])} ${f(r[0][1])}${smooth(r)}Z`;
    };
    const grad = (name: string, y0: number, y1: number, c: string, o0: number, o1: number) =>
      `<linearGradient id="${id}${name}${n}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(y0)}" y2="${f(y1)}"><stop offset="0" stop-color="${c}" stop-opacity="${f(o0 * 100)}%"/><stop offset="1" stop-color="${c}" stop-opacity="${f(o1 * 100)}%"/></linearGradient>`;
    g += `<defs>${grad('u', ys(over, Math.min), ys(edge, Math.max), INK.lidFill, 0.05, 0.35 + 0.4 * k)}${grad('h', ys(edge, Math.min), ys(under, Math.max), onGround ? INK.coldPool : INK.smoke, onGround ? 0.5 : 0.2 + 0.35 * k, onGround ? 0.22 : 0)}</defs><path d="${shape(edge, under)}" fill="url(#${id}h${n})"/><path d="${shape(over, edge)}" fill="url(#${id}u${n})"/><path d="M${f(edge[0][0])} ${f(edge[0][1])}${smooth(edge)}" fill="none" stroke="${INK.lid}" stroke-width="${f(small ? 1.3 : 1.7 + 1.9 * k)}" stroke-linecap="round"/>`;
  });

  /* 6. strength you can count: one arrow for every m/s, hung under the top. Broken where wind tears the thermals */
  if (big)
    for (const t of lifts) {
      const every = Math.max(1, Math.round(56 / hourW));
      for (let i = Math.floor(every / 2); i < t.hours.length; i += every) {
        const c = t.k[i];
        const px = x(t.hours[i]);
        const y1 = Math.max(16, y(t.hi[i]) + 19);
        const n = Math.min(Math.max(1, Math.round(c)), Math.floor((F.floor - y1) / 11) + 1);
        const torn = airs.find(a => a.hour.hour === t.hours[i])?.lift?.torn;
        if (c < R.climbMin || n < 1 || px < left + 8 || px > right - 8) continue;
        let d = '';
        for (let q = 0; q < n; q++) d += `M${f(px - 7 + (torn ? (q % 2 ? 3 : -3) : 0))} ${f(y1 + q * 11)}l7 -6 7 6`;
        g += `<path d="${d}" fill="none" stroke="${c > 2.6 ? INK.white : INK.liftLine}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"${torn ? ' stroke-dasharray="4 4.5"' : ''}/>`;
      }
    }

  /* 7. new air arriving, behind the clouds */
  for (const t of [...all('front'), ...all('breeze'), ...all('outflow')]) {
    const px = x(t.hours[0]);
    const y1 = Math.max(-6, y(t.hi[0]));
    const kind = t.kind as 'front' | 'breeze' | 'outflow';
    const col = kind === 'front' ? INK.front : kind === 'breeze' ? INK.breeze : INK.dark;
    const run = clamp(hourW * (kind === 'front' ? 1.5 : 0.9), 6, 40);
    const y0 = F.floor;
    const nose = `M${f(px)} ${f(y0)}C${f(px - 5)} ${f(y0 - 14)} ${f(px + run * 0.18)} ${f(mix(y0, y1, 0.5))} ${f(px + run)} ${f(y1)}`;
    const tail =
      kind === 'front'
        ? `L${f(px + run + hourW * 2.2)} ${f(y1)}L${f(px + hourW * 2.6)} ${f(y0)}`
        : `C${f(px + run + hourW)} ${f(y1 - 2)} ${f(px + run + hourW * 1.6)} ${f(y1 + 3)} ${f(px + run + hourW * 2.4)} ${f(y1 + (y0 - y1) * 0.25)}L${f(px + run + hourW * 2.4)} ${f(y0)}`;
    g += `<defs><linearGradient id="${id}${kind[0]}w" gradientUnits="userSpaceOnUse" x1="${f(px)}" x2="${f(px + run + hourW * 2.3)}" y1="0" y2="0"><stop offset="0" stop-color="${col}" stop-opacity=".42"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs><path d="${nose}${tail}Z" fill="url(#${id}${kind[0]}w)"/><path d="${nose}" fill="none" stroke="${col}" stroke-width="${small ? 1.8 : 3}" stroke-linecap="round"/>`;
    if (!small) {
      const n = kind === 'front' ? Math.max(2, Math.round((y0 - y1) / 44)) : 2;
      for (let i = 0; i < n; i++) {
        const k = (i + 0.6) / n;
        const k2 = Math.min(1, k + 11 / (y0 - y1 + 1));
        const at = (q: number): Pt => {
          const u = 1 - q;
          return [
            u ** 3 * px + 3 * u * u * q * (px - 5) + 3 * u * q * q * (px + run * 0.18) + q ** 3 * (px + run),
            u ** 3 * y0 + 3 * u * u * q * (y0 - 14) + 3 * u * q * q * mix(y0, y1, 0.5) + q ** 3 * y1
          ];
        };
        const [ax, ay] = at(k);
        const [bx, by] = at(k2);
        g += `<path d="M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}L${f((ax + bx) / 2 - 9)} ${f((ay + by) / 2 - 3)}Z" fill="${col}"/>`;
      }
    }
  }

  /* 8. cloud layers */
  all('deck').forEach((t, n) => {
    if (t.lo.every(z => z > F.hi)) return;
    const cover = t.k.reduce((a, b) => a + b, 0) / t.k.length;
    const a = start(t);
    const b = end(t);
    const wavy = day.things.some(
      w => w.kind === 'wave' && w.lo.some((z, i) => z - 400 < t.lo[0] && w.hi[i] + 400 > t.hi[0])
    );
    if (t.fact.level !== 'low' && wavy && t.hi[0] - t.lo[0] < 700) {
      const w = small ? 16 : 46;
      for (let px = a + w * 0.8; px < b; px += w * 1.9) g += lens(px, y(t.hi[0]) + 4, w);
      return;
    }
    if (t.fact.ice && t.fact.level === 'high') {
      g += wisps(
        a,
        b,
        Math.max(3, y(Math.min(F.hi, t.hi[0]))),
        Math.max(12, y(t.lo[0]) - Math.max(3, y(Math.min(F.hi, t.hi[0])))),
        cover
      );
      return;
    }
    const cut = (z: number) => Math.max(top - 4, y(z));
    const T = along(t, t.hi).map(([px], i, all0): Pt => [
      px,
      cut(t.hi[Math.min(t.hi.length - 1, Math.max(0, i - 1))] + (all0.length ? 0 : 0))
    ]);
    const B = along(t, t.lo).map(([px, py]): Pt => [px, Math.max(cut(t.hi[0]) + 5, Math.min(F.floor, py))]);
    const dark = clamp(cover * 0.6 + (Math.max(...t.hi) - Math.min(...t.lo)) / 5000);
    if (cover >= R.coverFull) {
      g += layer(T, B, { id: `${id}d${n}`, bump: small ? 10 : 26, dark });
      return;
    }
    const at = (p: readonly Pt[]) => (px: number) => {
      let i = 0;
      while (i < p.length - 2 && p[i + 1][0] < px) i++;
      const q = p[i];
      const r = p[i + 1] ?? q;
      return q[1] + (r[1] - q[1]) * clamp((px - q[0]) / (r[0] - q[0] || 1));
    };
    g += flock(a, b, at(T), at(B), cover, { size: small ? 13 : 44, seed: n * 7 });
  });

  /* 9. rain and snow, then the clouds it falls from */
  for (const kind of ['rain', 'sleet', 'snow', 'glaze'] as const)
    for (const t of all(kind)) {
      const m = t.k.indexOf(Math.max(...t.k));
      const storm = day.things.some(
        s => s.kind === 'storm' && s.k.some(k => k >= 2) && s.hours.some(h => t.hours.includes(h))
      );
      g += fall(start(t) + 3, end(t), Math.max(4, y(t.hi[m])) + 4, F.floor - 1, {
        kind,
        rate: t.k[m],
        melt: t.fact.melts ? y(t.fact.melts as number) : null,
        light: storm,
        gap: small ? 6 : 11
      });
    }
  all('heap').forEach((t, n) => {
    if (t.lo.every(z => z > F.hi + 100)) return;
    if (t.fact.kind === 'tower') return;
    const cover = Math.max(...t.k);
    const a = start(t);
    const b = end(t);
    const spread = t.fact.kind === 'spread';
    const w = small ? 13 : 30 + 16 * cover;
    const gap = w * (spread ? 0.82 : 0.95 + 1.1 * (1 - cover));
    const at = (z: readonly number[], px: number) => {
      let i = 0;
      while (i < t.hours.length - 1 && x(t.hours[i + 1]) < px) i++;
      const q = Math.min(t.hours.length - 1, i + 1);
      const k = clamp((px - x(t.hours[i])) / (x(t.hours[q]) - x(t.hours[i]) || 1));
      return y(mix(z[i], z[q], k));
    };
    for (let px = a + w * 0.55, i = 0; px < b - w * 0.2 || i === 0; px += gap, i++) {
      const base = at(t.lo, px);
      const deep = base - at(t.hi, px);
      g += cloud(
        Math.min(px, right - w * 0.4),
        base,
        w * (0.85 + (0.3 * ((i * 37) % 10)) / 10),
        clamp(deep, w * 0.42, small ? w * 0.6 : 58),
        { grey: spread && cover > 0.8, seed: i + n * 11 }
      );
    }
    if (t.fact.suck && big) {
      const m = Math.floor(t.hours.length / 2);
      const px = x(t.hours[m]);
      const py = at(t.lo, px) + 8;
      g += `<path d="M${f(px - 9)} ${f(py + 13)}q7 -3 8 -12M${f(px + 9)} ${f(py + 13)}q-7 -3 -8 -12M${f(px - 5)} ${f(py + 5)}l4.5 -5 1.5 6M${f(px + 5)} ${f(py + 5)}l-4.5 -5 -1.5 6" fill="none" stroke="${INK.white}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  });
  const cells = all('heap').filter(t => t.fact.kind === 'tower');
  const storms = all('storm');
  cells.forEach((t, n) => {
    const w0 = x(t.hours.at(-1)! + half) - x(t.hours[0] - half);
    const grow = !small && w0 < 34 ? (34 - w0) / 2 : 0;
    const a = Math.max(left - 4, x(t.hours[0] - half) - grow);
    const b = Math.min(right + 4, x(t.hours.at(-1)! + half) + grow);
    const lows = t.lo.filter(z => z > 0).sort((p, q) => p - q);
    const base = Math.max(small ? 14 : 34, y(lows[lows.length >> 1]));
    const hi = Math.max(...t.hi);
    g += tower(a, b, base, Math.max(3, y(hi)), !!t.fact.ice || hi > F.hi, `${id}t${n}`);
  });
  storms.forEach((t, n) => {
    const own = cells.some(c => c.hours.some(h => t.hours.includes(h)));
    const a = x(t.hours[0] - half);
    const b = x(t.hours.at(-1)! + half);
    const m = (a + b) / 2;
    const w = Math.max(small ? 9 : 34, b - a);
    const i = t.k.indexOf(Math.max(...t.k));
    const low = own
      ? cells
          .find(c => c.hours.some(h => t.hours.includes(h)))!
          .lo.slice()
          .sort((p, q) => p - q)[0]
      : t.lo[i];
    const base = Math.max(small ? 14 : 34, y(low));
    const sure = t.k[i] >= 2;
    if (!own) g += tower(m - w / 2, m + w / 2, base, sure ? 3 : Math.max(3, base - 84), sure, `${id}s${n}`);
    g +=
      bolt(own ? m : m - w * 0.1, base + (small ? 8 : 20), small ? 0.85 : 1.9, !sure) +
      (big && w > 60 ? bolt(m + w * 0.28, base + 15, 1.3, !sure) : '');
  });

  /* 10. fog and freezing height */
  all('fog').forEach((t, n) => {
    const p = along(t, t.hi);
    g += fog(
      p.map(([px, py]): Pt => [px, Math.min(py, F.floor - (small ? 5 : 15))]),
      F.floor + 3,
      `${id}f${n}`
    );
  });
  const cold = airs.flatMap((a): Pt[] => (a.freeze === null ? [] : [[inX(x(a.hour.hour)), y(a.freeze)]]));
  if (cold.length > 1 && !small) {
    const ground = airs[0].hour.ground;
    const shown = airs.filter(a => a.freeze !== null && a.freeze < F.hi - (F.hi - F.lo) * 0.04);
    const below = airs.filter(a => a.freeze !== null && a.freeze <= a.hour.ground + 30).length;
    if (shown.length) {
      const p: Pt[] = [[left, cold[0][1]], ...cold, [right, cold.at(-1)![1]]];
      const e = shown.at(-1)!;
      const ey = clamp(y(e.freeze!), 12, F.floor - 10);
      g +=
        `<path d="M${f(p[0][0])} ${f(p[0][1])}${smooth(p)}" fill="none" stroke="${INK.ice}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>` +
        flake(
          Math.min(right - 11, x(e.hour.hour) + 4),
          below > airs.length / 2 ? y(Math.max(ground, F.lo)) - 12 : ey,
          6.5
        );
    }
  }
  /* 11. frost inside cloud that is colder than freezing but still wet */
  if (big)
    for (const t of all('icing')) {
      const a = start(t);
      const b = end(t);
      const at = (list: readonly number[], px: number) => {
        let i = 0;
        while (i < t.hours.length - 1 && Math.abs(x(t.hours[i + 1]) - px) < Math.abs(x(t.hours[i]) - px)) i++;
        return list[i];
      };
      for (let px = a + 13, i = 0; px < b - 4; px += 27, i++) {
        const lo = y(at(t.lo, px));
        const hi = Math.max(4, y(Math.min(F.hi, at(t.hi, px))));
        if (lo - hi > 9) g += flake(px, mix(lo, hi, i % 2 ? 0.7 : 0.35), 5.2, INK.rain, 1.5);
      }
    }

  /* 12. what the forecast does not say is hatched. It must never look like a clear and calm sky */
  const gaps = (key: 'levels' | 'cloud'): [number, number][] => {
    const out: [number, number][] = [];
    for (const a of airs) {
      if (!a.missing.has(key)) continue;
      const p = inX(x(a.hour.hour - half));
      const q = inX(x(a.hour.hour + half));
      const last = out.at(-1);
      if (last && p - last[1] < 1) last[1] = q;
      else out.push([p, q]);
    }
    return out;
  };
  const blind = gaps('levels');
  const cloudy = gaps('cloud');
  if (blind.length || cloudy.length)
    g +=
      `<defs>${hatch(`${id}h`, INK.gap, small ? 5 : 8)}</defs>` +
      blind
        .map(
          ([a, b]) =>
            `<rect x="${f(a)}" y="${top}" width="${f(b - a)}" height="${f(F.floor - top)}" fill="url(#${id}h)"/>`
        )
        .join('') +
      cloudy
        .filter(([a, b]) => !blind.some(([p, q]) => a >= p - 1 && b <= q + 1))
        .map(([a, b]) => `<rect x="${f(a)}" y="0" width="${f(b - a)}" height="${small ? 5 : 11}" fill="url(#${id}h)"/>`)
        .join('');
  return `<defs><clipPath id="${id}z"><rect x="${f(left - 0.5)}" y="${top}" width="${f(wide + 1)}" height="${f(F.floor + 12)}"/></clipPath></defs><g clip-path="url(#${id}z)">${g}</g>`;
}

/** Wind marks on a grid of hours and heights, coloured only where they pass a limit. */
interface WindMarks {
  readonly hours: readonly number[];
  readonly heights: readonly number[];
  readonly style: 'barb' | 'arrow';
  /** m/s to the pilot's unit */ readonly unit: (ms: number) => number;
  readonly skip?: (h: number) => boolean;
}
export function paintWind(day: Day, place: Place, F: Frame, M: WindMarks): string {
  const { hours, heights, skip = () => false } = M;
  const south = place.lat < 0;
  let g = '';
  for (const h of hours) {
    const a = day.airs.reduce((p, q) => (Math.abs(q.hour.hour - h) < Math.abs(p.hour.hour - h) ? q : p), day.airs[0]);
    if (!a || skip(h)) continue;
    for (const z of heights) {
      const w = windAt(a.hour, z);
      if (!w || z < a.hour.ground - 50) continue;
      const lim =
        place.landing !== null && z < place.landing + 300 && z < place.launch - 80 ? F.limits.land : F.limits.wind;
      const over = w.speed > lim * R.farOver ? INK.no : w.speed > lim * 1.02 ? INK.careDark : null;
      const inside = !!a.lift && a.lift.climb > 1.2 && z < a.lift.top - 60;
      const col = over ?? (inside && a.lift!.climb > 2.6 ? INK.white : INK.ink);
      g += `<g opacity="${over ? 1 : inside ? 0.9 : 0.6}">${M.style === 'barb' ? barb(F.x(h), F.y(z), w.from, M.unit(w.speed), col, { halo: over ? INK.white : undefined, south }) : arrow(F.x(h), F.y(z), w, col, 0.92, over ? INK.white : undefined)}</g>`;
    }
  }
  return g;
}
