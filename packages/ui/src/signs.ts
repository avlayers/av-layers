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

/**
 * The call as a shape: circle, triangle, square, each with its own sign, so it reads without colour. A dashed edge means something was not
 * checked. `inverse` is for a ground that already wears the colour of the call.
 */
export function markSvg(kind: MarkKind, size = 28, soft = false, inverse = false, label = ''): string {
  const ok = 'var(--wm-ok)';
  const care = 'var(--wm-care)';
  const edge = light['care-edge'];
  const no = 'var(--wm-no)';
  const white = 'var(--wm-on-strong)';
  const deep = light.ink;
  const dash = 'stroke-dasharray="5.3 3.75"';
  const body =
    kind === 'ok'
      ? soft
        ? `<circle cx="17" cy="17" r="14.4" fill="${white}" stroke="${ok}" stroke-width="2.8" ${dash}/><path d="M10.5 17.5l4.6 4.8L24 12.8" stroke="${ok}" stroke-width="3.7" ${ROUND}/>`
        : `<circle cx="17" cy="17" r="16" fill="${inverse ? white : ok}"/><path d="M9.5 17.5l5.2 5.4L25 11.8" stroke="${inverse ? ok : white}" stroke-width="4.4" ${ROUND}/>`
      : kind === 'care'
        ? soft
          ? `<path d="M17 4L31 30H3z" fill="${white}" stroke="${edge}" stroke-width="2.8" ${dash} stroke-linejoin="round"/><path d="M17 13v7.4M17 25v.5" stroke="${edge}" stroke-width="3.7" ${ROUND}/>`
          : `<path d="M17 2.8L32 30.7H2z" fill="${inverse ? deep : care}" stroke="${inverse ? deep : care}" stroke-width="3" stroke-linejoin="round"/><path d="M17 12v8.7M17 25.8v.5" stroke="${inverse ? care : deep}" stroke-width="4.2" ${ROUND}/>`
        : kind === 'no'
          ? soft
            ? `<rect x="2.6" y="2.6" width="28.8" height="28.8" rx="5" fill="${white}" stroke="${no}" stroke-width="2.8" ${dash}/><path d="M11 11l12 12M23 11L11 23" stroke="${no}" stroke-width="3.8" ${ROUND}/>`
            : `<rect x="1" y="1" width="32" height="32" rx="6" fill="${inverse ? white : no}"/><path d="M10 10l14 14M24 10L10 24" stroke="${inverse ? no : white}" stroke-width="4.6" ${ROUND}/>`
          : kind === 'unknown'
            ? `<circle cx="17" cy="17" r="14.4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="4 4"/><path d="M13.2 13.6a4 4 0 1 1 5.6 3.7c-1.2.6-1.8 1.3-1.8 2.7M17 24.3v.4" stroke="currentColor" stroke-width="3" ${ROUND}/>`
            : kind === 'none'
              ? `<path d="M9.5 17h15" stroke="currentColor" stroke-width="4" ${ROUND}/>`
              : '';
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 34 34" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${body}</svg>`;
}

/** Climb in arrows, one weak to three strong. `color` is the ink of its strength on paper. */
export function chevronsSvg(climb: number, size = 20, color = 'currentColor'): string {
  const count = climb < 0.35 ? 0 : climb < 1 ? 1 : climb < 2 ? 2 : 3;
  const arrows = Array.from({ length: count }, (_, i) => `<path d="M6 ${19 - i * 6}l6-5 6 5"/>`).join('');
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${arrows || '<path d="M6 13h12"/>'}</svg>`;
}

/** Text that is safe inside a drawing. */
export const escapeText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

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
