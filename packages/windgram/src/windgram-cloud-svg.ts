// Joined convective profiles, compact base marks and the sky-cover strip.

import type { SkyCoverSpan } from './windgram-clouds.ts';
import { clamp, formatQuantity, svgNumber as fmt } from './windgram-format.ts';
import { CLOUD_PATH } from './windgram-glyphs.ts';
import { escapeMarkup as escape, svgText as text } from './windgram-markup.ts';
import { heightToY } from './windgram-vertical.ts';
import type { WindgramCloud, WindgramView } from './windgram-view.ts';

export function cloudGlyph(x: number, y: number, scale: number, od: boolean, title: string) {
  const kind = od ? 'od' : 'cu';
  return `<g class="wg-cloud-symbol" data-cumulus="${kind}" transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(scale)})"><title>${od ? 'OD' : 'Cu'} · ${escape(title)}</title>` +
    `<path d="${CLOUD_PATH}" class="wg-cloud-${kind}"/><path d="M-19 0H21" class="wg-cloud-${kind}-base"/></g>`;
}

const xy = (x: number, y: number) => `${fmt(x)} ${fmt(y)}`;

// At each sample the outer crest is the true top, open above the plot when the top is off the chart. Between samples both
// lobes turn inward, leaving the air above a growing or shrinking layer clear.
function crest(run: WindgramCloud[], fraction: number, pxPerM: number) {
  const first = run[0]!, last = run.at(-1)!;
  const level = (c: WindgramCloud) => c.y - c.cumulus.depthM * pxPerM * fraction;
  let d = `M${xy(first.left, first.y)}Q${xy(first.left, level(first))} ${xy(first.x, level(first))}`;
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1]!, b = run[i]!, dx = b.x - a.x;
    const start = level(a), end = level(b), h = Math.min(a.y - start, b.y - end);
    if (dx < 13 || h < 7) {
      d += 'L' + xy(b.x, end);
      continue;
    }
    const at = (t: number, inset = 0) => xy(a.x + dx * t, start + (end - start) * t + inset);
    const dip = Math.min(14, dx * 0.37, h * 0.35);
    const mid = (i % 2 ? 0.39 : 0.61) + (1 - fraction) * 0.22;
    if (dx > 36 && Math.abs(start - end) < dx) {
      const u = mid * 0.58, v = u + 0.41;
      d += `C${at(u * 0.5)} ${at(u)} ${at(u, dip * 0.76)}C${at(u + 0.02)} ${at(v - 0.05)} ${at(v, dip)}C${at(v + 0.04)} ${at(0.91)} ${at(1)}`;
    } else {
      d += `C${at(mid * 0.6)} ${at(mid)} ${at(mid, dip)}C${at(mid + 0.07)} ${at(0.87)} ${at(1)}`;
    }
  }
  return d + `Q${xy(last.right, level(last))} ${xy(last.right, last.y)}`;
}

function cloudTitle(view: WindgramView, c: WindgramCloud) {
  const { baseM, depthM, topTempC } = c.cumulus;
  const m = (z: number) => formatQuantity(z, 'elevation', 0, view.unitSystem);
  return `${view.hours[c.hourIndex]!.label} · ${m(baseM)} MSL` + (depthM ? ` · ↕ ${m(depthM)}` : '') +
    (topTempC == null ? '' : ` · ${formatQuantity(topTempC, 'temperature', 0, view.unitSystem)}`);
}

function coldTop({ cumulus: layer }: WindgramCloud) {
  return layer.kind === 'overdeveloped' && layer.glaciated === true && layer.depthM >= 1500;
}

// One body per stretch of joined samples: neighbouring hours whose layers overlap, and no tower over three times as deep as
// its neighbour, so a sudden tower stands alone; across a change of kind they must also share half the shallower depth.
function cloudBody(run: WindgramCloud[], view: WindgramView, id: string, n: number) {
  const first = run[0]!, last = run.at(-1)!;
  const kind = (c: WindgramCloud) => `${c.cumulus.kind === 'overdeveloped' ? 'od' : 'cu'}${coldTop(c) ? ' cold' : ''}`;
  const pxPerM = view.plotHeight / (view.topM - view.floorM);
  const floor = run.slice().reverse().map(c => 'L' + xy(c.x, c.y)).join('') + 'L' + xy(first.left, first.y);
  const base = 'M' + xy(last.right, last.y) + floor;
  const outline = crest(run, 1, pxPerM);
  const title = `<title>${escape(run.map(c => `${c.cumulus.kind === 'overdeveloped' ? 'OD' : 'Cu'} · ${cloudTitle(view, c)}`).join('\n'))}</title>`;
  const depth = Math.max(...run.map(c => c.cumulus.depthM)) * pxPerM;
  let rows = '';
  if (first.columnWidth > 16 && depth >= 28 && !run.some(c => c.cumulus.topM > view.topM)) {
    const count = Math.max(1, Math.min(3, Math.floor(depth / 45)));
    for (let k = 1; k <= count; k++) rows += `<path d="${crest(run, k / (count + 1), pxPerM)}" fill="none" opacity=".62"/>`;
  }
  // One kind draws as it always has. Mixed kinds share one outline and each shades the body through a mask: opaque over its
  // own samples, switching to a neighbour of another kind over a short ramp at the half-way time, so the hour a cloud turns
  // OD stays readable. A cold top then rims its own samples.
  const kinds = [...new Set(run.map(kind))], one = kinds.length < 2;
  const x0 = first.left - 2, width = last.right - x0 + 2, box = `x="${fmt(x0)}" y="${view.top}" width="${fmt(width)}" height="${fmt(view.plotHeight)}"`;
  let defs = '', layers = '', rims = '';
  kinds.forEach((k, i) => {
    const od = k.startsWith('od'), cold = k.endsWith('cold'), m = `${id}-mix${n}-${i}`, mask = ` mask="url(#${m})"`;
    const group = (glaciated: boolean, extra: string) => `<g class="wg-stack${glaciated ? ' wg-cloud-od-glaciated' : ''}" data-cumulus="${od ? 'od' : 'cu'}"${extra}>`;
    const baseLine = `<path d="${base}" fill="none" stroke-width="${od ? 2.8 : 1.7}"/>` + (od ? `<path d="${base}" fill="none" stroke="var(--wg-plot)" stroke-width=".9"/>` : '');
    const body = `<path d="${outline}${floor}Z" fill="${od ? '#657d9a' : `url(#${id}-cu)`}" ${one ? 'stroke-width="1.25"' : 'stroke="none"'}/>`;
    if (one) {
      layers = `${group(cold, ' data-cloud-body=""')}${title}${body}${rows}${baseLine}</g>`;
      return;
    }
    defs += `<linearGradient id="${m}-g" gradientUnits="userSpaceOnUse" x1="${fmt(x0)}" x2="${fmt(x0 + width)}">` +
      run.slice(1).map((b, j) => {
        const a = run[j]!, mid = (a.x + b.x) / 2, ramp = (b.x - a.x) * 0.075;
        const stop = (x: number, c: WindgramCloud) => `<stop offset="${fmt((x - x0) / width)}" stop-color="${kind(c) === k ? '#fff' : '#000'}"/>`;
        return stop(mid - ramp, a) + stop(mid + ramp, b);
      }).join('') +
      `</linearGradient><mask id="${m}" maskUnits="userSpaceOnUse" ${box}><rect ${box} fill="url(#${m}-g)"/></mask>`;
    layers += group(false, mask) + body + baseLine + '</g>';
    if (cold) rims += `${group(true, mask)}<path d="${outline}" fill="none" stroke-width="1.25"/></g>`;
  });
  return one ? layers : `<g class="wg-stack-mix" data-cloud-body="">${title}<defs>${defs}</defs>${layers}<g class="wg-stack" data-cumulus="outline"><path d="${outline}${floor}Z" fill="none" stroke-width="1.25"/>${rows}</g>${rims}</g>`;
}

// One marker per off-scale stretch of one kind, above the winds and below the storm strip.
function overflow(run: WindgramCloud[], view: WindgramView) {
  const marks: { x: number; panel: number; od: boolean }[] = [];
  for (let i = 0; i < run.length; i++) {
    if (run[i]!.cumulus.topM <= view.topM) continue;
    const left = run[i]!.x;
    while (i + 1 < run.length && run[i + 1]!.cumulus.topM > view.topM && run[i + 1]!.cumulus.kind === run[i]!.cumulus.kind) i++;
    marks.push({ x: clamp((left + run[i]!.x) / 2, run[0]!.panelLeft + 6, run[0]!.panelRight - 6), panel: run[0]!.panelLeft,
      od: run[i]!.cumulus.kind === 'overdeveloped' });
  }
  return marks;
}

// Whether the deeper of two neighbours is a tower: OD, or Cu at least 1500 m deep. Shallow Cu tripling is ordinary growth.
const isTowerPair = (a: WindgramCloud['cumulus'], b: WindgramCloud['cumulus']) => {
  const deep = a.depthM > b.depthM ? a : b;
  return deep.kind === 'overdeveloped' || deep.depthM >= 1500;
};

export function cloudDrawing(view: WindgramView, scale: number, id: string) {
  const glyphs: WindgramCloud[] = [];
  const stretches: WindgramCloud[][] = [];
  for (const c of view.clouds) {
    const layer = c.cumulus;
    if (!(layer.depthM > 0) || (layer.topM <= view.topM && c.y - heightToY(view, layer.topM) < 2.5) || !view.sourceHours[c.hourIndex]!.levels.some(l => l.heightM != null)) {
      // Thin only the unresolved base marks. A resolved sample always shapes the outline.
      if (c.y > view.bottom || (view.dayPanels && (c.x - c.panelLeft < 29 * scale || c.panelRight - c.x < 33 * scale))) continue;
      const last = glyphs.at(-1);
      if (!last || last.panelLeft !== c.panelLeft || c.x - last.x >= Math.max(20, 38 * scale)) glyphs.push(c);
      else if (layer.kind === 'overdeveloped') glyphs[glyphs.length - 1] = c;
      continue;
    }
    const prev = stretches.at(-1)?.at(-1);
    const joined = prev && prev.panelLeft === c.panelLeft && prev.hourIndex + 1 === c.hourIndex &&
      !c.gapBefore && Math.min(prev.cumulus.topM, layer.topM) - Math.max(prev.cumulus.baseM, layer.baseM) >
      (prev.cumulus.kind === layer.kind ? 0 : Math.min(prev.cumulus.depthM, layer.depthM) / 2) &&
      (Math.max(prev.cumulus.depthM, layer.depthM) <= 3 * Math.min(prev.cumulus.depthM, layer.depthM) || !isTowerPair(prev.cumulus, layer));
    if (joined) stretches.at(-1)!.push(c);
    else stretches.push([c]);
  }
  const bodies = stretches.length ? `<defs><linearGradient id="${id}-cu" x2="0" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="#8faecb"/></linearGradient></defs>` +
    stretches.map((run, n) => cloudBody(run, view, id, n)).join('') : '';
  const marks = glyphs.map(c => cloudGlyph(c.x, c.y, scale, c.cumulus.kind === 'overdeveloped', cloudTitle(view, c))).join('') +
    // Within 12 px of each other in one panel two chevrons blur into one: keep one, the OD one where they differ.
    stretches.flatMap(run => overflow(run, view)).reduce<{ x: number; panel: number; od: boolean }[]>((kept, m) => {
      const last = kept.at(-1);
      if (!last || last.panel !== m.panel || m.x - last.x >= 12) kept.push(m);
      else if (m.od && !last.od) kept[kept.length - 1] = m;
      return kept;
    }, []).map(({ x }) => `<path data-cloud-overflow="" d="M${xy(x - 5, view.top + 16)}l5 -4 5 4v2l-5 -4 -5 4Zm0 5 5 -4 5 4v2l-5 -4 -5 4Z"/>`).join('');
  return { bodies, glyphs, marks };
}

/**
 * The x for an OVC badge `halfW` wide in `x..x + width`, clear of each storm bolt at `boltXs` by `reach`: the span's
 * centre, else the middle of its widest bolt-free stretch; null when no stretch fits.
 */
function badgeX(x: number, width: number, halfW: number, reach: number, boltXs: readonly number[]): number | null {
  const clear = (at: number) => boltXs.every(b => Math.abs(b - at) > reach);
  if (clear(x + width / 2)) return x + width / 2;
  const lo = x + halfW, hi = x + width - halfW, edges = [lo - reach, ...[...boltXs].sort((a, b) => a - b), hi + reach];
  let best: number | null = null, room = 0;
  for (let i = 1; i < edges.length; i++) {
    const from = Math.max(lo, edges[i - 1]! + reach), to = Math.min(hi, edges[i]! - reach);
    if (to - from > room) [best, room] = [(from + to) / 2, to - from];
  }
  return best;
}

/** One span of the sky strip; its OVC badge moves aside for, or gives way to, storm bolts at `boltXs`. */
export function skyCoverSpanSvg(span: SkyCoverSpan, view: Pick<WindgramView, 'top'>, boltXs: readonly number[] = []): string {
  const capH = 9.5;
  const highOnly = Boolean(span.highLevelOnly);
  const tierLabel = highOnly
    ? `High ${span.tier === 'ovc' ? 'overcast' : 'broken'} cirrus above chart`
    : span.tier === 'ovc'
      ? 'Overcast'
      : 'Broken';
  const badgeLabel = highOnly ? 'HI OVC' : 'OVC';
  const pillHalfW = highOnly ? 16.5 : 12;
  const minSpanForBadge = highOnly ? 38 : 34;
  const cx = span.tier === 'ovc' && span.width >= minSpanForBadge ? badgeX(span.x, span.width, pillHalfW, pillHalfW + 5, boltXs) : null;
  return (
    `<g class="wg-sky-cover" data-sky-cover="${span.tier}">` +
    `<title>${escape(`${tierLabel} (up to ${Math.round(span.coverPercent)}%)`)}</title>` +
    `<rect x="${fmt(span.x)}" y="${view.top}" width="${fmt(span.width)}" height="${capH}" class="${highOnly ? 'wg-sky-high' : `wg-sky-${span.tier}`}"/>` +
    (span.tier === 'ovc'
      ? `<line x1="${fmt(span.x)}" x2="${fmt(span.x + span.width)}" y1="${fmt(view.top + capH)}" y2="${fmt(view.top + capH)}" class="${highOnly ? 'wg-sky-high-edge' : 'wg-sky-ovc-edge'}"/>` +
        (cx !== null
          ? `<rect x="${fmt(cx - pillHalfW)}" y="${fmt(view.top + 0.8)}" width="${pillHalfW * 2}" height="7.9" rx="2.2" class="wg-sky-label-back"/>` +
            text(cx, view.top + 7.2, badgeLabel, 'text-anchor="middle" class="wg-sky-label"')
          : '')
      : '') +
    `</g>`
  );
}
