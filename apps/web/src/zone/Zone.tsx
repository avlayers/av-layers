/** Airspace, one zone at a time: cut open and seen from the side, with the ground and the lift of the hour under it. */
import { missing, valueOf, type Airspace } from '@av/feed';
import { facts, inRing, latLon, metresPerUnit, pointName, step, type Pos, type Spot, type Verdict } from '@av/pilot';
import { liftInk, liftTone, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { escapeText, Fab, Icon, IconButton, Svg } from '@av/ui';
import { ownHours, skyOf } from '../core/bars.ts';
import { define, render } from '../core/run.ts';
import { isDark, S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { feed, U, weekOf } from '../core/world.ts';
import { shapeOf } from '../map/lines.ts';
import { tool } from '../map/tools.ts';
import { zoneInk } from '../paint/picture.ts';
import { skyGradient, SKY_LOW, text, INK } from '../paint/text.ts';
import { ReliefButton, ReliefTools } from '../shell/App.tsx';
import { Head } from '../shell/Head.tsx';
import { Nothing } from '../shell/Nothing.tsx';
import type { PaneView } from '../shell/panes.ts';
import { isWide } from '../shell/size.ts';
import { slider } from '../shell/sliders.ts';

/** Half the length of the cut, m, how many heights it is made of, and how fine the ground is, m. */
const HALF = 13_000;
const COUNT = 104;
const GRID = 150;
/** Airspace without a ceiling, or far above where anybody soars, runs out at the top of the picture, m. */
const TALLEST = 5000;
interface Slice {
  readonly points: readonly { readonly metres: number; readonly at: Pos; readonly ground: number }[];
  readonly zones: readonly { readonly zone: Airspace; readonly spans: readonly (readonly [number, number])[] }[];
}
const around = (at: Pos): readonly [number, number, number, number] => {
  const r = (HALF * 1.05) / metresPerUnit(at[1]);
  return [at[0] - r, at[1] - r, at[0] + r, at[1] + r];
};
let kept: { readonly key: string; readonly slice: Slice } | null = null;
function slice(): Slice | null {
  const { zone } = S;
  if (!zone) return null;
  const box = around(zone.at);
  const relief = feed().relief(box, GRID);
  const all = feed().airspace(box);
  const heights = valueOf(relief);
  const key = [...zone.at, zone.azimuth, relief.state, all.state].join();
  if (kept?.key === key) return kept.slice;
  if (!heights) return null;
  const line = Array.from({ length: COUNT + 1 }, (_, i) => {
    const metres = -HALF + (2 * HALF * i) / COUNT;
    const at = step(zone.at, zone.azimuth, metres);
    return { metres, at, ground: heights.at(...at) };
  });
  /* past the edge of the known ground its last height goes on */
  const known = line.findIndex(({ ground }) => ground !== null);
  let last = line[known]?.ground ?? 0;
  const points = line.map(({ ground, ...point }) => ({ ...point, ground: (last = ground ?? last) }));
  const zones = (valueOf(all) ?? [])
    .map(one => {
      const spans: (readonly [number, number])[] = [];
      let from: number | null = null;
      points.forEach(({ metres, at }, i) => {
        const inside = one.rings.some(ring => inRing(at, ring));
        if (inside) from ??= metres;
        if (from !== null && (!inside || i === COUNT)) {
          spans.push([from, metres]);
          from = null;
        }
      });
      return { zone: one, spans };
    })
    .filter(({ spans }) => spans.length)
    .sort((a, b) => a.zone.low - b.zone.low);
  kept = { key, slice: { points, zones } };
  return kept.slice;
}
/** The zone the page is about: the chosen one, else the lowest over the point. */
const chosen = (cut: Slice) => {
  const { zones } = cut;
  const at = S.zone!;
  return (
    zones.find(({ zone }) => zone.name === at.name) ??
    zones.find(({ zone }) => zone.rings.some(ring => inRing(at.at, ring))) ??
    zones[0] ??
    null
  );
};
/** Top of the lift over the middle of the cut, or the ground where nothing rises. */
function liftAt(t: number): { readonly top: number | null; readonly climb: number } {
  const hour = S.zone && valueOf(weekOf(latLon(S.zone.at)))?.at(t);
  const climb = hour?.lift.climb ?? 0;
  return { top: hour && climb >= 0.35 ? Math.min(hour.lift.top ?? 0, hour.lift.base ?? Infinity) : null, climb };
}
/** Green: this hour's lift stays below it. Amber: lift reaches it, or it starts at the ground. Red: closed. */
function verdictOf(cut: Slice, t: number): Verdict {
  const one = chosen(cut);
  if (!one) return 'ok';
  const { zone, spans } = one;
  const under = cut.points.filter(({ metres }, i) => i % 6 === 0 && spans.some(([a, b]) => metres >= a && metres <= b));
  const { top } = liftAt(t);
  if (zone.kind === 'nogo') return 'no';
  if (zone.low <= Math.min(...under.map(({ ground }) => ground), Infinity) + 150) return 'care';
  return top !== null && top > zone.low - 100 ? 'care' : 'ok';
}
ownHours('zone', day => {
  const cut = slice();
  const at = S.zone?.at;
  if (!cut || !at) return { state: 'loading' };
  const middle = cut.points[COUNT >> 1]!.ground;
  const place = {
    ...latLon(at),
    alt: middle,
    at,
    sectors: Array(8).fill(2),
    flat: true,
    faces: null
  } as unknown as Spot;
  return {
    state: 'ready',
    value: HOURS.map(hour => {
      const t = day * 24 + hour;
      const air = valueOf(weekOf(latLon(at)))?.at(t);
      const verdict = air ? verdictOf(cut, t) : 'unknown';
      const { top } = liftAt(t);
      return {
        verdict,
        soft: air?.outlook ?? false,
        height:
          verdict === 'no' || verdict === 'unknown' ? 0 : 0.3 + 0.7 * clamp(((top ?? middle) - middle) / 2300) ** 0.68,
        sky: skyOf(air ? facts(air, place) : null),
        sign: verdict === 'ok' || verdict === 'unknown' ? null : 'air',
        name: verdict === 'ok' ? '' : 'Airspace'
      };
    })
  };
});

function drawing(cut: Slice, w: number, h: number): string {
  const { points, zones } = cut;
  const one = chosen(cut);
  const hi = Math.max(3600, ...zones.map(({ zone }) => Math.min(zone.high, TALLEST))) + 350;
  const lo = Math.min(...points.map(({ ground }) => ground)) - 160;
  const format = U();
  const { azimuth } = S.zone!;
  const x = (metres: number) => ((metres + HALF) / (2 * HALF)) * w;
  const y = (z: number) => h - ((z - lo) / (hi - lo)) * h;
  const middle = points[COUNT >> 1]!.ground;
  const { top, climb } = liftAt(S.t);
  const halo = SKY_LOW;
  const ground = points.map(({ metres, ground: z }, i) => `${i ? 'L' : 'M'}${f(x(metres))} ${f(y(z))}`).join('');
  let out = `<defs>${skyGradient('zone-sky')}</defs><rect width="${w}" height="${h}" fill="url(#zone-sky)"/>`;
  if (top !== null) out += `<path d="M0 ${f(y(top))}H${w}V${h}H0Z" fill="${liftTone(climb)}" fill-opacity=".72"/>`;
  for (const { zone, spans } of zones)
    for (const [a, b] of spans) {
      const on = zone === one?.zone;
      const ink = zoneInk(zone);
      const high = Math.max(1.5, y(zone.high));
      const low = y(Math.max(zone.low, lo));
      const { dash } = shapes.ZONES[zone.kind];
      out += `<rect x="${f(x(a) + 1)}" y="${f(high)}" width="${f(x(b) - x(a) - 2)}" height="${f(Math.max(4, low - high))}" fill="${ink}" fill-opacity="${on ? 0.3 : 0.1}" stroke="${ink}" stroke-width="${on ? 2.6 : 1.4}"${dash ? ` stroke-dasharray="${dash}"` : ''} data-act="zone-pick:${escapeText(zone.name)}" class="tap"/>`;
    }
  out += `<path d="${ground}L${w} ${h}L0 ${h}Z" fill="var(--wm-ground)"/><path d="M${w / 2} 0V${f(y(middle))}" stroke="${INK}" stroke-width="1.800" stroke-dasharray="2 5" stroke-linecap="round"/><circle cx="${w / 2}" cy="${f(y(middle))}" r="5" fill="#fff" stroke="${light.ink}" stroke-width="2.400"/>`;
  if (one) {
    const [a, b] = [...one.spans].sort((p, q) => q[1] - q[0] - p[1] + p[0])[0]!;
    const thin = x(b) - x(a) < 170 && x(b) < w - 56;
    const at = thin ? x(b) + 7 : Math.min(w - 8, x(b) - 9);
    const style = { align: thin ? 'start' : 'end', size: 14.5, weight: 740, color: INK, halo } as const;
    out +=
      text(at, Math.max(18, y(one.zone.high) + (thin ? 5 : 18)), format.height(one.zone.high), style) +
      (one.zone.low > middle + 150 ? text(at, y(one.zone.low) - 7, format.height(one.zone.low), style) : '');
  }
  if (top !== null && top > middle + 60) {
    /* the top of lift stands beside the middle, on the side where no limit of the zone is written at its height */
    const color = liftInk(climb, isDark());
    const taken =
      one !== null && [y(one.zone.high) + 13, y(one.zone.low) - 12].some(line => Math.abs(line - y(top)) < 19);
    out += `<path d="M${w / 2 - 15} ${f(y(top))}h30" stroke="${color}" stroke-width="2.600" stroke-linecap="round"/>${text(w / 2 + (taken ? -20 : 20), y(top) + 5, format.height(top), { size: 14.5, weight: 740, color, halo, align: taken ? 'end' : 'start' })}`;
  }
  const rad = (azimuth * Math.PI) / 180;
  const sx = Math.sin(rad) * 19;
  const sy = -Math.cos(rad) * 19;
  const there = pointName(azimuth);
  const back = pointName(azimuth + 180);
  out +=
    text(8, h - 8, back, { size: 13.5, weight: 740, color: '#fff' }) +
    text(w - 8, h - 8, there, { size: 13.5, weight: 740, color: '#fff', align: 'end' });
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Airspace from the side">${out}<g data-slide="azimuth" role="slider" tabindex="0" aria-label="Turn the cut. Now ${back} to ${there}" aria-valuenow="${azimuth}" class="grip" transform="translate(33 34)"><circle r="26" fill="var(--wm-paper)" fill-opacity=".92"/><path d="M0 -25l4.500 7h-9z" fill="var(--wm-ink-soft)"/><path d="M${f(-sx)} ${f(-sy)}L${f(sx)} ${f(sy)}" stroke="${INK}" stroke-width="3" stroke-linecap="round"/><circle cx="${f(sx)}" cy="${f(sy)}" r="5.500" fill="${INK}"/><circle r="2.600" fill="var(--wm-paper)" stroke="${INK}" stroke-width="1.800"/></g></svg>`;
}

function Zone({ w }: { readonly w: number }) {
  const cut = slice();
  const box = S.zone && around(S.zone.at);
  const wait = box && missing(feed().airspace(box), feed().relief(box, GRID));
  if (!cut || wait)
    return (
      <>
        <Head tone="plain" title={S.zone?.name || ' '} />
        <Nothing of={wait} />
      </>
    );
  const one = chosen(cut);
  const verdict = verdictOf(cut, S.t);
  const hours = one?.zone.hours;
  return (
    <>
      <Head tone={verdict} title={one?.zone.name ?? ''} words={one?.zone.name ?? ''}>
        {one?.zone.cls && (
          <b class="zone-class" data-hold={`Class ${one.zone.cls}`}>
            {one.zone.cls}
          </b>
        )}
        {hours && (
          <span
            class="zone-hours"
            data-hold={hours.state === 'ready' ? `Active ${hours.value}` : 'When it is active is not known here'}
          >
            <Icon id="clock" size={18} weight={2.4} />
            {hours.state === 'ready' ? hours.value : <Icon id="off" size={16} weight={2.4} />}
          </span>
        )}
        {cut.zones.length > 1 && (
          <>
            <IconButton act="zone-next:-1" icon="prev" label="Previous zone" weight={2.6} />
            <IconButton act="zone-next:1" icon="next" label="Next zone" weight={2.6} />
          </>
        )}
      </Head>
      <Svg of={drawing(cut, w, isWide() ? 320 : 214)} />
    </>
  );
}
slider('azimuth', {
  move({ x, y }) {
    if (S.zone) {
      S.zone = {
        ...S.zone,
        azimuth: (Math.round((Math.atan2(x - 0.5, 0.5 - y) * 180) / Math.PI / 15) * 15 + 360) % 360
      };
      render();
    }
  }
});
define({
  /** The cut through a zone over the open place, from a chip in its picture. */
  zone(name) {
    if (!S.site) return;
    openZone(S.site.at, name);
    S.map.airspace = true;
  },
  'zone-at'(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) openZone([x, y]);
  },
  'zone-pick'(name) {
    if (S.zone) S.zone = { ...S.zone, name };
  },
  'zone-next'(by) {
    const cut = slice();
    if (!cut || !S.zone) return;
    const { zones } = cut;
    const now = chosen(cut);
    const next = zones[(zones.indexOf(now!) + Number(by) + zones.length) % zones.length];
    if (next) S.zone = { ...S.zone, name: next.zone.name };
  }
});
function openZone(at: Pos, name = ''): void {
  S.zone = { at, azimuth: S.zone?.azimuth ?? 0, name };
  S.pane = 'zone';
  S.page = null;
  S.week = S.tall = false;
  S.relief = false;
}

tool('zone', {
  tap() {
    S.pane = null;
    S.zone = null;
  },
  under(stage, c) {
    const cut = slice();
    const one = cut && chosen(cut);
    const { zone } = S;
    if (!zone) return;
    if (one)
      stage.world('lines', (own, k) => {
        const { area, border } = shapeOf(one.zone);
        own.fillStyle = own.strokeStyle = zoneInk(one.zone);
        own.globalAlpha = 0.16;
        own.fill(area, 'evenodd');
        own.globalAlpha = 1;
        own.lineWidth = 4 / k;
        own.lineJoin = 'round';
        own.stroke(border);
      });
    const a = stage.at(...step(zone.at, zone.azimuth, -HALF));
    const b = stage.at(...step(zone.at, zone.azimuth, HALF));
    const p = stage.at(...zone.at);
    c.lineCap = 'round';
    for (const [width, color] of [
      [7, 'rgba(255,255,255,.9)'],
      [3, light.ink]
    ] as const) {
      c.lineWidth = width;
      c.strokeStyle = color;
      c.beginPath();
      c.moveTo(...a);
      c.lineTo(...b);
      c.stroke();
    }
    c.beginPath();
    c.arc(...b, 6, 0, 7);
    c.fillStyle = light.ink;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = '#fff';
    c.stroke();
    c.beginPath();
    c.arc(...p, 6.5, 0, 7);
    c.fillStyle = '#fff';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = light.ink;
    c.stroke();
  }
});
export const zonePane: PaneView = {
  Body: Zone,
  tool: true,
  Low: () => null,
  Top: () => (
    <>
      <div class="corner" data-side="left">
        <Fab act="close" icon="close" label="Close" />
      </div>
      <div class="corner" data-side="right">
        <ReliefButton />
        <ReliefTools />
        <Fab act="over:airspace" icon="air" label="Airspace" on />
      </div>
    </>
  )
};
