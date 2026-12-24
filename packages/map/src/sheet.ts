/** A small piece of land drawn on a canvas from heights and lines: no tiles, no network, no WebGL. For the sample region, tests and the offline demo. */
import { landPicture } from './land.ts';
import type { Pos } from '@av/pilot';
import { toScreen, type Size, type View } from './camera.ts';
import type { Name } from './names.ts';
import type { Credit, Ground, GroundLook } from './stage.ts';

/** Lines as differences in tenths of a unit from the corner of the land. */
type Lines = readonly (readonly number[])[];
export interface SheetData {
  readonly corner: Pos;
  /** Units per height, and how many there are. */
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float32Array;
  readonly lakes: Lines;
  readonly rivers: Lines;
  readonly border: Lines;
  readonly lifts: Lines;
  readonly roads: { readonly main: Lines; readonly middle: Lines; readonly small: Lines };
  readonly names: readonly Name[];
  readonly credits: readonly Credit[];
  /** Finer pictures of the relief, where somebody has them: a base and tiles of `size` units. */
  readonly pictures?: Readonly<
    Partial<
      Record<
        'relief' | 'photo',
        { readonly base: string; readonly size: number; tile(column: number, row: number): string }
      >
    >
  >;
}

const path = (lines: Lines, close = false): Path2D => {
  const out = new Path2D();
  for (const line of lines) {
    for (let i = 0, x = 0, y = 0; i < line.length; i += 2) {
      x += line[i]!;
      y += line[i + 1]!;
      if (i) out.lineTo(x / 10, y / 10);
      else out.moveTo(x / 10, y / 10);
    }
    if (close) out.closePath();
  }
  return out;
};
/** Land drawn from files instead of tiles, for the sample and for tests. @internal */
export function createSheet(data: SheetData): Ground {
  const { corner, cell, cols, rows, heights } = data;
  const wide = cols * cell;
  const high = rows * cell;
  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d', { alpha: false })!;
  const lakes = path(data.lakes, true);
  const rivers = path(data.rivers);
  const border = path(data.border);
  const lifts = path(data.lifts);
  const roads = [path(data.roads.small), path(data.roads.middle), path(data.roads.main)] as const;
  const reliefs = new Map<string, HTMLCanvasElement>();
  const pictures = new Map<string, HTMLImageElement>();
  const listeners = new Set<() => void>();
  let look: GroundLook = 'stone';
  let density = 1;
  let w = 0;
  let h = 0;

  function relief(name: GroundLook): HTMLCanvasElement {
    let made = reliefs.get(name);
    if (!made)
      reliefs.set(
        name,
        (made = landPicture({ cols, rows, metres: 73.4 * cell, at: (i, j) => heights[j * cols + i]! }, name))
      );
    return made;
  }
  function pictureAt(url: string): HTMLImageElement | null {
    let image = pictures.get(url);
    if (!image) {
      pictures.set(url, (image = new Image()));
      image.onload = () => {
        for (const listener of listeners) listener();
      };
      image.src = url;
    }
    return image.complete && image.naturalWidth ? image : null;
  }

  return {
    el: canvas,
    range: { box: [corner[0], corner[1], corner[0] + wide, corner[1] + high], least: 0.3, most: 14 },
    credits: data.credits,
    resize(width, height, scale) {
      w = width;
      h = height;
      density = scale;
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    },
    look(next) {
      look = next;
    },
    names: () => data.names,
    onChange(listener) {
      listeners.add(listener);
    },
    destroy() {
      canvas.remove();
      listeners.clear();
    },
    picture([x0, y0, x1, y1], px) {
      const own = Object.assign(document.createElement('canvas'), { width: px, height: px });
      paint(
        own.getContext('2d', { alpha: false })!,
        { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: px / (x1 - x0) },
        { w: px, h: px, below: 0 },
        1
      );
      return own;
    },
    draw(view, size) {
      paint(c, view, size, density);
    }
  };

  function paint(c: CanvasRenderingContext2D, view: View, size: Size, density: number): void {
    const { w, h } = size;
    const { k } = view;
    const dark = look === 'slate' || look === 'sat';
    const photo = look === 'sat' ? data.pictures?.photo : undefined;
    const fine = photo ?? (look === 'sat' ? undefined : data.pictures?.relief);
    const [left, top] = toScreen(view, size, ...corner);
    c.setTransform(density, 0, 0, density, 0, 0);
    c.fillStyle = dark ? '#1b2b3c' : '#e3e7df';
    c.fillRect(0, 0, w, h);
    c.imageSmoothingQuality = 'high';
    c.setTransform(density * k, 0, 0, density * k, density * left, density * top);
    const base = fine && pictureAt(fine.base);
    c.drawImage(base || relief(look), 0, 0, wide, high);
    if (fine && k * density > 1.15) {
      const { size: s, tile } = fine;
      const x0 = -left / k;
      const y0 = -top / k;
      for (let j = Math.max(0, Math.floor(y0 / s)); j * s < Math.min(high, y0 + h / k); j++)
        for (let i = Math.max(0, Math.floor(x0 / s)); i * s < Math.min(wide, x0 + w / k); i++) {
          const image = pictureAt(tile(i, j));
          if (image)
            c.drawImage(
              image,
              i * s,
              j * s,
              (image.naturalWidth * s) / 1024 + 0.6 / k,
              (image.naturalHeight * s) / 1024 + 0.6 / k
            );
        }
    }
    if (fine && look !== 'sat' && look !== 'stone') {
      c.globalCompositeOperation = 'multiply';
      if (look === 'slate') {
        c.fillStyle = '#2f4560';
        c.fillRect(0, 0, wide, high);
      } else c.drawImage(relief(look), 0, 0, wide, high);
      c.globalCompositeOperation = 'source-over';
    }
    const stroke = (line: Path2D, color: string, width: number) => {
      c.strokeStyle = color;
      c.lineWidth = width / k;
      c.stroke(line);
    };
    c.lineJoin = c.lineCap = 'round';
    c.fillStyle = look === 'slate' ? '#16344e' : look === 'sat' ? '#2c4f66' : '#a9cbe0';
    c.fill(lakes);
    if (!dark) stroke(lakes, '#7fafcb', 0.8);
    if (k > 0.55)
      stroke(
        rivers,
        look === 'slate' ? '#26506f' : look === 'sat' ? '#53809b' : '#9bc2da',
        Math.max(0.8, Math.min(2.6, k * 1.1))
      );
    if (k > 0.5) {
      const fill = look === 'slate' ? '#5a6f86' : look === 'sat' ? '#d8d2be' : '#fff';
      const edge = look === 'slate' ? '#0f1d2c' : look === 'sat' ? 'rgba(20,28,20,.5)' : '#c3bdb2';
      roads.forEach((road, i) => {
        if (!i && k < 1.5) return;
        const width = i
          ? (i === 2 ? 1.7 : 1.15) * Math.max(0.7, Math.min(3, k))
          : Math.max(1.2, Math.min(4.4, k * 0.8));
        stroke(road, edge, width + 1.2);
        stroke(road, fill, width);
      });
    }
    if (k > 1.9) {
      c.setLineDash([3.2 / k, 2.6 / k]);
      stroke(lifts, dark ? '#c9d6e3' : '#5d6b7b', 1.3);
    }
    c.setLineDash([7 / k, 4 / k, 1.5 / k, 4 / k]);
    stroke(border, dark ? '#9db0c4' : '#8e8197', 1.1);
    c.setLineDash([]);
  }
}
