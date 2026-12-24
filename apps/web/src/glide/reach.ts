/** The reach on the map: deeper blue is more height in hand, everything outside goes quiet. */
import { light } from '@av/tokens';
import type { Stage } from '@av/map';
import type { GlideMap } from '@av/pilot';
import { S } from '../core/state.ts';
import { glideNow, reachNow } from './model.ts';

const BLUES: readonly (readonly [from: number, rgb: readonly [number, number, number]])[] = [
  [0, [173, 200, 246]],
  [100, [123, 164, 238]],
  [300, [72, 126, 224]],
  [600, [34, 88, 196]],
  [1000, [18, 58, 140]]
];
/** The same steps for the key beside the map. */
export const REACH_KEY: readonly (readonly [color: string, metres: number])[] = BLUES.map(
  ([from, [r, g, b]]) => [`rgb(${r} ${g} ${b})`, from] as const
);
const FINE = 3;
const INSIDE = 132;
const OUTSIDE = 84;
const VEIL = 'rgba(21,48,79,.33)';

interface Drawn {
  readonly picture: HTMLCanvasElement;
  readonly bare: HTMLCanvasElement;
  readonly edge: Path2D;
}
const drawn = new WeakMap<GlideMap, Drawn>();
function draw(map: GlideMap): Drawn {
  const known = drawn.get(map);
  if (known) return known;
  const { height } = map.reach;
  const { n, z } = map.reach.ground;
  const all = n * n;
  const left = new Float32Array(all);
  /* a soft edge: twice over the neighbours */
  let inside = Float32Array.from(height, h => (h > 0 ? 1 : 0));
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(all);
    for (let j = 1; j < n - 1; j++)
      for (let i = 1; i < n - 1; i++) {
        const k = j * n + i;
        const F = inside;
        next[k] =
          (F[k]! * 4 +
            (F[k - 1]! + F[k + 1]! + F[k - n]! + F[k + n]!) * 2 +
            F[k - n - 1]! +
            F[k - n + 1]! +
            F[k + n - 1]! +
            F[k + n + 1]!) /
          16;
      }
    inside = next;
  }
  for (let k = 0; k < all; k++) left[k] = height[k]! > 0 ? height[k]! - z[k]! : -1;
  for (let k = n; k < all - n; k++)
    if (left[k]! < 0 && inside[k]! > 0.2) {
      let sum = 0;
      let count = 0;
      for (const d of [-1, 1, -n, n])
        if (height[k + d]! > 0) {
          sum += height[k + d]! - z[k + d]!;
          count++;
        }
      left[k] = count ? sum / count : 20;
    }
  const size = n * FINE;
  const make = () => Object.assign(document.createElement('canvas'), { width: size, height: size });
  const picture = make();
  const bare = make();
  const c = picture.getContext('2d')!;
  const image = c.createImageData(size, size);
  const o = image.data;
  for (let j = 0, p = 0; j < size; j++)
    for (let i = 0; i < size; i++, p += 4) {
      const fx = Math.max(0, Math.min(n - 1.01, (i + 0.5) / FINE - 0.5));
      const fy = Math.max(0, Math.min(n - 1.01, (j + 0.5) / FINE - 0.5));
      const x = fx | 0;
      const y = fy | 0;
      const u = fx - x;
      const v = fy - y;
      const k = y * n + x;
      const at = (Q: Float32Array) =>
        (Q[k]! * (1 - u) + Q[k + 1]! * u) * (1 - v) + (Q[k + n]! * (1 - u) + Q[k + n + 1]! * u) * v;
      if (at(inside) < 0.5) {
        o[p] = 21;
        o[p + 1] = 48;
        o[p + 2] = 79;
        o[p + 3] = OUTSIDE;
        continue;
      }
      const hand = at(left);
      let step = 0;
      while (step < BLUES.length - 1 && hand >= BLUES[step + 1]![0]) step++;
      const [r, g, b] = BLUES[step]![1];
      o[p] = r;
      o[p + 1] = g;
      o[p + 2] = b;
      o[p + 3] = INSIDE;
    }
  c.putImageData(image, 0, 0);
  /* the 3D ground takes the reach without the veil around it */
  for (let p = 3; p < o.length; p += 4) o[p] = o[p] === INSIDE ? 175 : 0;
  bare.getContext('2d')!.putImageData(image, 0, 0);
  const edge = new Path2D();
  const cross = (a: number, b: number) => (0.5 - a) / (b - a);
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const k = j * n + i;
      const a = inside[k]!;
      const b = inside[k + 1]!;
      const d = inside[k + n]!;
      const e = inside[k + n + 1]!;
      const cuts: [number, number][] = [];
      if (a > 0.5 !== b > 0.5) cuts.push([i + cross(a, b), j]);
      if (b > 0.5 !== e > 0.5) cuts.push([i + 1, j + cross(b, e)]);
      if (d > 0.5 !== e > 0.5) cuts.push([i + cross(d, e), j + 1]);
      if (a > 0.5 !== d > 0.5) cuts.push([i, j + cross(a, d)]);
      for (let m = 0; m + 1 < cuts.length; m += 2) {
        edge.moveTo(...cuts[m]!);
        edge.lineTo(...cuts[m + 1]!);
      }
    }
  const made = { picture, bare, edge };
  drawn.set(map, made);
  return made;
}
/** North-west corner and width of the reach in world units, and its picture without the veil, for the ground in 3D. */
export function reachPicture(): {
  readonly picture: HTMLCanvasElement;
  readonly x: number;
  readonly y: number;
  readonly size: number;
} | null {
  const map = S.pane === 'glide' ? reachNow() : null;
  return (
    map && {
      picture: draw(map).bare,
      x: map.at[0] - (map.side + 0.5) * map.cell,
      y: map.at[1] - (map.side + 0.5) * map.cell,
      size: map.ground.n * map.cell
    }
  );
}

export function drawReach(stage: Stage, c: CanvasRenderingContext2D): void {
  const now = glideNow();
  const { w, h } = stage.size;
  const { k } = stage.view;
  if (!now) return;
  const { map, line } = now;
  const { picture, edge } = draw(map);
  const span = map.ground.n * map.cell * k;
  const [x, y] = stage.at(map.at[0] - (map.side + 0.5) * map.cell, map.at[1] - (map.side + 0.5) * map.cell);
  const cell = map.cell * k;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, x, y, span, span);
  c.fillStyle = VEIL;
  c.fillRect(0, 0, w, Math.max(0, y));
  c.fillRect(0, y + span, w, Math.max(0, h - y - span));
  c.fillRect(0, y, Math.max(0, x), span);
  c.fillRect(x + span, y, Math.max(0, w - x - span), span);
  c.save();
  c.translate(x + cell / 2, y + cell / 2);
  c.scale(cell, cell);
  c.lineCap = 'round';
  c.lineWidth = 2.6 / cell;
  c.strokeStyle = light.plan;
  c.stroke(edge);
  c.restore();
  if (!line) return;
  const path = line.path.map(at => stage.at(...at));
  c.lineJoin = c.lineCap = 'round';
  for (const [width, color] of [
    [7, '#fff'],
    [4, line.ok ? '#0f3e9e' : light.no]
  ] as const) {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.setLineDash(line.ok ? [] : [7, 7]);
    c.beginPath();
    path.forEach(([a, b], i) => {
      if (i) c.lineTo(a, b);
      else c.moveTo(a, b);
    });
    c.stroke();
  }
  c.setLineDash([]);
  /* where it gets tight on the way */
  if (line.ok && line.low && line.low.height < 200) {
    c.beginPath();
    c.arc(...stage.at(...line.low.at), 5, 0, 7);
    c.fillStyle = line.low.height < S.glide.spare ? light.care : '#fff';
    c.fill();
    c.lineWidth = 2.4;
    c.strokeStyle = light.ink;
    c.stroke();
  }
}
