// Compact cloud base marks and the sky-cover strip.

import type { SkyCoverSpan } from './windgram-clouds.ts';
import { svgNumber as fmt } from './windgram-format.ts';
import { CLOUD_PATH } from './windgram-glyphs.ts';
import { escapeMarkup as escape, svgText as text } from './windgram-markup.ts';

export function cloudGlyph(x: number, y: number, scale: number, od: boolean, title: string) {
  const kind = od ? 'od' : 'cu';
  return `<g class="wg-cloud-symbol" data-cumulus="${kind}" transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(scale)})"><title>${od ? 'OD' : 'Cu'} · ${escape(title)}</title>` +
    `<path d="${CLOUD_PATH}" class="wg-cloud-${kind}"/><path d="M-19 0H21" class="wg-cloud-${kind}-base"/></g>`;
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
export function skyCoverSpanSvg(span: SkyCoverSpan, view: { readonly top: number }, boltXs: readonly number[] = []): string {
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
