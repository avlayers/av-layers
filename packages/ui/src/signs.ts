/** Small signs as SVG text, for drawings made of text and for `Svg`. Colours come from the tokens, so they follow the look. */
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { icons, type IconName } from '@av/tokens/icons';

/** `wait` keeps the place of a call that is on its way. */
export type MarkKind = 'ok' | 'care' | 'no' | 'unknown' | 'none' | 'wait';
const ROUND = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';

export const iconSvg = (id: IconName, size = 24, weight = 2.1, fill = 'none'): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[id]}</svg>`;

/** An icon inside a larger drawing, its corner at (x, y). */
export const iconAt = (id: IconName, x: number, y: number, size = 22, color = 'var(--wm-ink)', weight = 2): string =>
  `<svg x="${f(x)}" y="${f(y)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" color="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round">${icons[id]}</svg>`;

const WHITE = 'var(--wm-on-strong)';
const DASH = 'stroke-dasharray="5.3 3.75"';
interface Shape {
  /** Colours of the shape and of the sign on it. On a ground that already wears the first, they swap. */
  readonly inks: readonly [ground: string, sign: string];
  readonly full: (ground: string, sign: string) => string;
  /** With a dashed edge: something was not checked. */
  readonly soft: string;
}
/** Circle, triangle, square, each with its own sign, so a call reads without colour. */
const SHAPES: Readonly<Record<'ok' | 'care' | 'no', Shape>> = {
  ok: {
    inks: ['var(--wm-ok)', WHITE],
    full: (ground, sign) =>
      `<circle cx="17" cy="17" r="16" fill="${ground}"/><path d="M9.5 17.5l5.2 5.4L25 11.8" stroke="${sign}" stroke-width="4.4" ${ROUND}/>`,
    soft: `<circle cx="17" cy="17" r="14.4" fill="${WHITE}" stroke="var(--wm-ok)" stroke-width="2.8" ${DASH}/><path d="M10.5 17.5l4.6 4.8L24 12.8" stroke="var(--wm-ok)" stroke-width="3.7" ${ROUND}/>`
  },
  care: {
    inks: ['var(--wm-care)', light.ink],
    full: (ground, sign) =>
      `<path d="M17 2.8L32 30.7H2z" fill="${ground}" stroke="${ground}" stroke-width="3" stroke-linejoin="round"/><path d="M17 12v8.7M17 25.8v.5" stroke="${sign}" stroke-width="4.2" ${ROUND}/>`,
    soft: `<path d="M17 4L31 30H3z" fill="${WHITE}" stroke="${light['care-edge']}" stroke-width="2.8" ${DASH} stroke-linejoin="round"/><path d="M17 13v7.4M17 25v.5" stroke="${light['care-edge']}" stroke-width="3.7" ${ROUND}/>`
  },
  no: {
    inks: ['var(--wm-no)', WHITE],
    full: (ground, sign) =>
      `<rect x="1" y="1" width="32" height="32" rx="6" fill="${ground}"/><path d="M10 10l14 14M24 10L10 24" stroke="${sign}" stroke-width="4.6" ${ROUND}/>`,
    soft: `<rect x="2.6" y="2.6" width="28.8" height="28.8" rx="5" fill="${WHITE}" stroke="var(--wm-no)" stroke-width="2.8" ${DASH}/><path d="M11 11l12 12M23 11L11 23" stroke="var(--wm-no)" stroke-width="3.8" ${ROUND}/>`
  }
};
const PLAIN: Readonly<Record<'unknown' | 'none' | 'wait', string>> = {
  unknown: `<circle cx="17" cy="17" r="14.4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="4 4"/><path d="M13.2 13.6a4 4 0 1 1 5.6 3.7c-1.2.6-1.8 1.3-1.8 2.7M17 24.3v.4" stroke="currentColor" stroke-width="3" ${ROUND}/>`,
  none: `<path d="M9.5 17h15" stroke="currentColor" stroke-width="4" ${ROUND}/>`,
  wait: ''
};
function markArt(kind: MarkKind, soft: boolean, inverse: boolean): string {
  if (kind === 'unknown' || kind === 'none' || kind === 'wait') return PLAIN[kind];
  const { inks, full, soft: dashed } = SHAPES[kind];
  const [ground, sign] = inks;
  if (soft) return dashed;
  return inverse ? full(sign, ground) : full(ground, sign);
}
/** The call as a shape. `soft`: something was not checked. `inverse`: on a ground that already wears the colour of the call. */
export const markSvg = (kind: MarkKind, size = 28, soft = false, inverse = false, label = ''): string =>
  `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 34 34" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${markArt(kind, soft, inverse)}</svg>`;

/** Climbs from which there is one arrow, two and three, m/s. */
const ARROWS = [0.35, 1, 2];
/** Climb in arrows, one weak to three strong. `color` is the ink of its strength on paper. */
export function chevronsSvg(climb: number, size = 20, color = 'currentColor'): string {
  const arrows = ARROWS.filter(from => climb >= from).map((_, i) => `<path d="M6 ${19 - i * 6}l6-5 6 5"/>`);
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${arrows.join('') || '<path d="M6 13h12"/>'}</svg>`;
}

const ESCAPES = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;']
] as const;
/** Text that is safe inside a drawing, and back. */
export const escapeText = (text: string): string =>
  ESCAPES.reduce((safe, [sign, name]) => safe.replaceAll(sign, name), text);
export const plainText = (safe: string): string =>
  ESCAPES.reduceRight((text, [sign, name]) => text.replaceAll(name, sign), safe);

/** The ground of a blank spot. */
export const hatch = (id: string, x: number, y: number, w: number, h: number): string =>
  `<pattern id="${id}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V7" stroke="var(--wm-bar)" stroke-width="1.6" stroke-opacity=".55"/></pattern><rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="6" fill="url(#${id})"/>`;
/** A blank spot inside a drawing: hatched, with the sign of what belongs there and the crossed cloud of a source that is out. */
export function blankAt(id: string, x: number, y: number, w: number, h: number, icon?: IconName): string {
  const size = Math.min(22, h - 4);
  const both = icon ? size * 2 + 4 : size;
  const left = x + (w - both) / 2;
  const top = y + (h - size) / 2;
  const ink = 'var(--wm-ink-soft)';
  return (
    hatch(id, x, y, w, h) +
    `<rect x="${f(left - 7)}" y="${f(top - 2)}" width="${f(both + 14)}" height="${f(size + 4)}" rx="${f(size / 2 + 2)}" fill="var(--wm-paper)"/>` +
    (icon ? iconAt(icon, left, top, size, ink, 2) : '') +
    iconAt('off', icon ? left + size + 4 : left, top, size, ink, 2)
  );
}
