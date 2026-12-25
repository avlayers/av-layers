/** The cut from the side: ground, the lift of the hour, every zone at its true heights, and the needle that turns the cut. */
import { pointName } from '@av/pilot';
import { liftInk, liftTone, shapes } from '@av/sky';
import { f, leastBy, vector } from '@av/sky/math';
import { light } from '@av/tokens';
import { escapeText } from '@av/ui';
import { isDark, S } from '../core/state.ts';
import { U } from '../core/world.ts';
import { zoneInk } from '../paint/picture.ts';
import { INK, SKY_LOW, skyGradient, text } from '../paint/text.ts';
import { liftAt } from './call.ts';
import { HALF, zoneIn, type Crossed, type Cut } from './cut.ts';

interface Paper {
  readonly cut: Cut;
  /** The zone the page is about. */
  readonly open: Crossed | null;
  readonly lift: ReturnType<typeof liftAt>;
  readonly w: number;
  readonly h: number;
  readonly lo: number;
  x(metres: number): number;
  y(z: number): number;
}
/** The picture reaches at least this high; airspace without a ceiling runs out at its top, m. */
const LEAST = 3600;
const MOST = 5000;
const OVER = 350;
const UNDER = 160;
function paperOf(cut: Cut, w: number, h: number): Paper {
  const hi = Math.max(LEAST, ...cut.zones.map(({ zone }) => Math.min(zone.high, MOST))) + OVER;
  const lo = Math.min(...cut.points.map(({ ground }) => ground)) - UNDER;
  return {
    cut,
    open: zoneIn(cut),
    lift: liftAt(S.t),
    w,
    h,
    lo,
    x: metres => ((metres + HALF) / (2 * HALF)) * w,
    y: z => h - ((z - lo) / (hi - lo)) * h
  };
}
function skyArt({ lift: { top, climb }, w, h, y }: Paper): string {
  const warm =
    top === null ? '' : `<path d="M0 ${f(y(top))}H${w}V${h}H0Z" fill="${liftTone(climb)}" fill-opacity=".72"/>`;
  return `<defs>${skyGradient('zone-sky')}</defs><rect width="${w}" height="${h}" fill="url(#zone-sky)"/>${warm}`;
}
/** Every zone, each a tap away; the open one stands out. */
const zonesArt = ({ cut, open, lo, x, y }: Paper): string =>
  cut.zones
    .flatMap(crossed => {
      const { zone, spans } = crossed;
      const isOpen = crossed === open;
      const ink = zoneInk(zone);
      const { dash } = shapes.ZONES[zone.kind];
      const top = Math.max(1.5, y(zone.high));
      const high = Math.max(4, y(Math.max(zone.low, lo)) - top);
      const look = isOpen ? 'fill-opacity="0.3" stroke-width="2.6"' : 'fill-opacity="0.1" stroke-width="1.4"';
      return spans.map(
        ([from, to]) =>
          `<rect x="${f(x(from) + 1)}" y="${f(top)}" width="${f(x(to) - x(from) - 2)}" height="${f(high)}" fill="${ink}" stroke="${ink}" ${look}${dash ? ` stroke-dasharray="${dash}"` : ''} data-act="zone-pick:${escapeText(zone.name)}" class="tap"/>`
      );
    })
    .join('');
/** The ground, and the place the cut goes through. */
function groundArt({ cut: { points, middle }, w, h, x, y }: Paper): string {
  const line = points.map(({ metres, ground }) => `${f(x(metres))} ${f(y(ground))}`).join('L');
  const at = f(y(middle.ground));
  return (
    `<path d="M${line}L${w} ${h}L0 ${h}Z" fill="var(--wm-ground)"/>` +
    `<path d="M${w / 2} 0V${at}" stroke="${INK}" stroke-width="1.800" stroke-dasharray="2 5" stroke-linecap="round"/><circle cx="${w / 2}" cy="${at}" r="5" fill="#fff" stroke="${light.ink}" stroke-width="2.400"/>`
  );
}

const WORDS = { size: 14.5, weight: 740, halo: SKY_LOW };
/** A piece narrower than this has its heights beside it, where there is room, px. */
const NARROW = 170;
const NUMBER = 56;
/** Lower than this over the ground the floor of a zone has no number, m. */
const FLOATS = 150;
/** Both limits of the open zone, in or beside its widest piece. */
function limitsArt({ cut: { middle }, open, w, x, y }: Paper): string {
  if (!open) return '';
  const { zone, spans } = open;
  const [from, to] = leastBy(spans, span => span[0] - span[1])!;
  const isBeside = x(to) - x(from) < NARROW && x(to) < w - NUMBER;
  const at = isBeside ? x(to) + 7 : Math.min(w - 8, x(to) - 9);
  const style = { ...WORDS, color: INK, align: isBeside ? 'start' : 'end' } as const;
  const { height } = U();
  const top = text(at, Math.max(18, y(zone.high) + (isBeside ? 5 : 18)), height(zone.high), style);
  return top + (zone.low > middle.ground + FLOATS ? text(at, y(zone.low) - 7, height(zone.low), style) : '');
}
/** Lift lower than this over the ground has no number, m. */
const LOW_LIFT = 60;
/** The top of the lift stands beside the middle, on the side where no limit of the zone is written at its height. */
function topArt({ cut: { middle }, open, lift: { top, climb }, w, y }: Paper): string {
  if (top === null || top <= middle.ground + LOW_LIFT) return '';
  const at = y(top);
  const written = open ? [y(open.zone.high) + 13, y(open.zone.low) - 12] : [];
  const isTaken = written.some(line => Math.abs(line - at) < 19);
  const color = liftInk(climb, isDark());
  const style = { ...WORDS, color, align: isTaken ? 'end' : 'start' } as const;
  const number = text(w / 2 + (isTaken ? -20 : 20), at + 5, U().height(top), style);
  return `<path d="M${w / 2 - 15} ${f(at)}h30" stroke="${color}" stroke-width="2.600" stroke-linecap="round"/>${number}`;
}
const NEEDLE = 19;
/** Which way the cut runs: names at both ends, and a needle to turn it. */
function needleArt({ w, h }: Paper): string {
  const { azimuth } = S.zone!;
  const [there, back] = [pointName(azimuth), pointName(azimuth + 180)];
  const [east, north] = vector({ speed: NEEDLE, from: azimuth + 180 });
  const style = { size: 13.5, weight: 740, color: '#fff' };
  const tip = `${f(east)} ${f(-north)}`;
  return (
    text(8, h - 8, back, style) +
    text(w - 8, h - 8, there, { ...style, align: 'end' }) +
    `<g data-slide="azimuth" role="slider" tabindex="0" aria-label="Turn the cut. Now ${back} to ${there}" aria-valuenow="${azimuth}" class="grip" transform="translate(33 34)">` +
    `<circle r="26" fill="var(--wm-paper)" fill-opacity=".92"/><path d="M0 -25l4.500 7h-9z" fill="var(--wm-ink-soft)"/>` +
    `<path d="M${f(-east)} ${f(north)}L${tip}" stroke="${INK}" stroke-width="3" stroke-linecap="round"/><circle cx="${f(east)}" cy="${f(-north)}" r="5.500" fill="${INK}"/>` +
    `<circle r="2.600" fill="var(--wm-paper)" stroke="${INK}" stroke-width="1.800"/></g>`
  );
}
export function cutPicture(cut: Cut, w: number, h: number): string {
  const paper = paperOf(cut, w, h);
  const parts = [skyArt, zonesArt, groundArt, limitsArt, topArt, needleArt].map(paint => paint(paper));
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Airspace from the side">${parts.join('')}</svg>`;
}
