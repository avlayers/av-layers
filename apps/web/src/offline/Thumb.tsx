/** What an area on the phone looks like: its land, or the strip along a route. */
import type { Extent } from '@av/feed';
import type { Pos } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Svg } from '@av/ui';
import { miniLand } from '../map/mini.ts';

const SIZE = 56;
/** Room around a strip, px. */
const ROOM = 18;
function stripArt(line: readonly Pos[]): string {
  const range = (axis: 0 | 1): readonly [least: number, most: number] => {
    const values = line.map(at => at[axis]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [[x0, x1], [y0, y1]] = [range(0), range(1)];
  const scale = (SIZE - ROOM) / Math.max(x1 - x0, y1 - y0, 1);
  const point = ([x, y]: Pos): string =>
    `${f(SIZE / 2 + (x - (x0 + x1) / 2) * scale)} ${f(SIZE / 2 + (y - (y0 + y1) / 2) * scale)}`;
  const path = `M${line.map(point).join('L')}`;
  return `<rect width="${SIZE}" height="${SIZE}" rx="10" fill="#dde4d8"/><path d="${path}" stroke="#fff" stroke-width="15"/><path d="${path}" stroke="${light.plan}" stroke-width="3"/>`;
}
export function Thumb({ extent }: { readonly extent: Extent }) {
  if ('line' in extent)
    return (
      <Svg
        of={`<svg width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${stripArt(extent.line)}</svg>`}
      />
    );
  const [x0, y0, x1, y1] = extent.box;
  const land = miniLand([(x0 + x1) / 2, (y0 + y1) / 2], SIZE, SIZE, SIZE / (x1 - x0));
  return (
    <Svg
      of={`<svg class="thumb" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" aria-hidden="true">${land}</svg>`}
    />
  );
}
