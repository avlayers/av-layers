/** Thunderclouds and lightning. */
import { f } from '../math.ts';
import { gradient, path, placed } from '../svg.ts';

/** Both sides of the trunk as billows that get smaller on the way up, different on the left and on the right, and at most `out` px wide. */
function billows(count: number, rise: number, pinch: number, out: number) {
  const share = Array.from({ length: count }, (_, i) => 1.35 - (0.7 * i) / Math.max(1, count - 1));
  const sum = share.reduce((a, b) => a + b, 0);
  const up = share.map(part => (part / sum) * rise);
  const down = [...up].reverse().map((part, i) => ((part + up[count - 1 - i]) / 2) * (i % 2 ? 1.12 : 0.9));
  const fit = rise / down.reduce((a, b) => a + b, 0);
  const arc = (height: number, dy: number) =>
    `a${f(Math.min(out, height * 0.56))} ${f(height * 0.54)} 0 0 0 ${f(-pinch)} ${f(dy)}`;
  return {
    right: up.map(height => arc(height, -height)).join(''),
    left: down.map(part => arc(part * fit, part * fit)).join('')
  };
}
/** Folds on the trunk: across from the middle and up from the base, in shares of its size. */
const FOLDS = [
  [-0.22, 0.16],
  [0.16, 0.24],
  [-0.08, 0.4],
  [0.22, 0.5],
  [-0.2, 0.56]
] as const;

/** A thundercloud. A frozen one has an anvil. */
export function tower(x0: number, x1: number, base: number, top: number, isFrozen: boolean, id: string): string {
  const w = x1 - x0;
  const h = Math.max(14, base - top);
  const middle = (x0 + x1) / 2;
  const rise = h * (isFrozen ? 0.66 : 0.72);
  const neck = base - rise;
  const count = Math.max(1, Math.min(4, Math.round(rise / Math.max(17, w * 0.44))));
  const pinch = Math.min(w * 0.055, 5);
  const xr = x1 - pinch * count;
  const xl = x0 + pinch * count;
  const { right, left } = billows(count, rise, pinch, w * 0.24);
  const anvil = (): string => {
    const out = Math.max(w * 0.46, 13);
    return (
      `C${f(xr)} ${f(neck - h * 0.13)} ${f(x1 + out * 0.42)} ${f(top + h * 0.1)} ${f(x1 + out * 1.2)} ${f(top + h * 0.045)}` +
      `C${f(x1 + out * 0.5)} ${f(top - 1)} ${f(middle + w * 0.24)} ${f(top - 1)} ${f(middle + w * 0.12)} ${f(top - 2)}` +
      `C${f(middle)} ${f(top - 5)} ${f(middle - w * 0.16)} ${f(top - 4)} ${f(middle - w * 0.22)} ${f(top)}` +
      `C${f(x0 - out * 0.3)} ${f(top)} ${f(x0 - out * 0.6)} ${f(top + 1)} ${f(x0 - out)} ${f(top + h * 0.05)}` +
      `C${f(x0 - out * 0.35)} ${f(top + h * 0.1)} ${f(xl)} ${f(neck - h * 0.13)} ${f(xl)} ${f(neck)}`
    );
  };
  const crown = (): string => {
    const half = xr - middle;
    return (
      `a${f(w * 0.24)} ${f(h * 0.17)} 0 0 0 ${f(-half * 0.72)} ${f(-h * 0.17)}` +
      `a${f(w * 0.26)} ${f(h * 0.17)} 0 0 0 ${f(-half * 0.62)} ${f(h * 0.01)}` +
      `L${f(middle - half * 0.34)} ${f(neck - h * 0.16)}A${f(w * 0.24)} ${f(h * 0.17)} 0 0 0 ${f(xl)} ${f(neck)}`
    );
  };
  const fold = ([a, b]: (typeof FOLDS)[number]): string =>
    `M${f(middle + a * w - w * 0.1)} ${f(base - b * h)}q${f(w * 0.05)} ${f(-w * 0.11)} ${f(w * 0.13)} ${f(-w * 0.08)}q${f(w * 0.09)} ${f(-w * 0.03)} ${f(w * 0.1)} ${f(w * 0.06)}`;
  const folds = w > 26 && h > 40 ? path('storm-folds', FOLDS.map(fold).join('')) : '';
  const shading = gradient(id, [
    ['storm-frozen', 0],
    ['storm-top', 0.3],
    ['storm', 1]
  ]);
  const body = `M${f(x0)} ${f(base)}Q${f(middle)} ${f(base + 5)} ${f(x1)} ${f(base)}${right}${isFrozen ? anvil() : crown()}${left}Z`;
  return shading + path('storm-cloud', body, { fill: id }) + folds;
}

/** The base of a storm along the top of a picture `width` wide. */
export const stormCeiling = (width: number): string =>
  path(
    'storm-ceiling',
    `M-6 -6H${width + 6}V22c-16 14-34 12-48 3-14 16-44 15-58 0-18 18-52 16-66-1-16 20-56 22-72 2-18 17-50 15-62-2-16 12-40 12-52 0-14 9-26 8-38 3z`
  );

/** Outline of a bolt around 0, 0, 19 px high. */
export const BOLT = 'M2.5 -8l-7.5 9.5h4.5l-2 7.5 8.5-10.5h-4.8l3.3-6.5z';
/** Lightning. Hollow where it is only possible. */
export const bolt = (x: number, y: number, size: number, hollow = false): string =>
  placed({ x, y, scale: size }, path('bolt', BOLT, { hollow }));
