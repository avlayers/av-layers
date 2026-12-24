/** A small piece of land drawn on a canvas from heights and lines: no tiles, no network, no WebGL. For the sample region, tests and the offline demo. */
import type { Pos } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { toScreen, type Size, type View } from './camera.ts';
import { INKS, type Inks } from './inks.ts';
import { landPicture } from './land.ts';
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

/** Tenths of a unit, one step after the other. */
function path(lines: Lines, close = false): Path2D {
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
}
type Pen = CanvasRenderingContext2D;
type Pictures = NonNullable<NonNullable<SheetData['pictures']>['relief']>;
/** Zooms from which finer pictures, rivers, roads, small roads and lifts are drawn, pixels for each unit. */
const FROM = { pictures: 1.15, rivers: 0.55, roads: 0.5, small: 1.5, lifts: 1.9 };
/** Metres in one unit of the sample region. */
const UNIT_M = 73.4;
/** Pixels across one of the finer pictures. */
const PICTURE_PX = 1024;

class DrawnLand implements Ground {
  readonly el = document.createElement('canvas');
  readonly range: Ground['range'];
  readonly credits: readonly Credit[];
  private readonly data: SheetData;
  private readonly wide: number;
  private readonly high: number;
  private readonly pen: Pen;
  private readonly lakes: Path2D;
  private readonly rivers: Path2D;
  private readonly border: Path2D;
  private readonly lifts: Path2D;
  private readonly roads: readonly { readonly path: Path2D; width(k: number): number; readonly from: number }[];
  private readonly reliefs = new Map<GroundLook, HTMLCanvasElement>();
  private readonly pictures = new Map<string, HTMLImageElement>();
  private readonly listeners = new Set<() => void>();
  private ground: GroundLook = 'stone';
  private density = 1;

  constructor(data: SheetData) {
    this.data = data;
    this.credits = data.credits;
    const [x, y] = data.corner;
    this.wide = data.cols * data.cell;
    this.high = data.rows * data.cell;
    this.range = { box: [x, y, x + this.wide, y + this.high], least: 0.3, most: 14 };
    this.pen = this.el.getContext('2d', { alpha: false })!;
    this.lakes = path(data.lakes, true);
    this.rivers = path(data.rivers);
    this.border = path(data.border);
    this.lifts = path(data.lifts);
    const { small, middle, main } = data.roads;
    this.roads = [
      { path: path(small), width: k => clamp(k * 0.8, 1.2, 4.4), from: FROM.small },
      { path: path(middle), width: k => 1.15 * clamp(k, 0.7, 3), from: FROM.roads },
      { path: path(main), width: k => 1.7 * clamp(k, 0.7, 3), from: FROM.roads }
    ];
  }
  resize(width: number, height: number, density: number): void {
    this.density = density;
    this.el.width = Math.round(width * density);
    this.el.height = Math.round(height * density);
  }
  look(next: GroundLook): void {
    this.ground = next;
  }
  names(): readonly Name[] {
    return this.data.names;
  }
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }
  destroy(): void {
    this.el.remove();
    this.listeners.clear();
  }
  draw(view: View, size: Size): void {
    this.paint(this.pen, view, size, this.density);
  }
  picture([x0, y0, x1, y1]: readonly [number, number, number, number], px: number): HTMLCanvasElement {
    const own = Object.assign(document.createElement('canvas'), { width: px, height: px });
    const view = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: px / (x1 - x0) };
    this.paint(own.getContext('2d', { alpha: false })!, view, { w: px, h: px, below: 0 }, 1);
    return own;
  }

  private paint(c: Pen, view: View, size: Size, density: number): void {
    const { k } = view;
    const ink = INKS[this.ground];
    const [left, top] = toScreen(view, size, ...this.data.corner);
    c.setTransform(density, 0, 0, density, 0, 0);
    c.fillStyle = ink.back;
    c.fillRect(0, 0, size.w, size.h);
    c.imageSmoothingQuality = 'high';
    /* from here on in units of the land */
    c.setTransform(density * k, 0, 0, density * k, density * left, density * top);
    this.paintRelief(c, [-left / k, -top / k, (size.w - left) / k, (size.h - top) / k], k * density, k);
    this.paintLines(c, ink, k);
  }
  private paintRelief(c: Pen, seen: readonly [number, number, number, number], sharpness: number, k: number): void {
    const { pictures } = this.data;
    const finer = this.ground === 'sat' ? pictures?.photo : pictures?.relief;
    const base = finer && this.load(finer.base);
    c.drawImage(base || this.relief(this.ground), 0, 0, this.wide, this.high);
    if (!finer) return;
    if (sharpness > FROM.pictures) this.paintPictures(c, finer, seen, k);
    if (this.ground === 'sat' || this.ground === 'stone') return;
    /* the finer relief is in the colours of one look; the others tint it */
    c.globalCompositeOperation = 'multiply';
    if (this.ground === 'slate') {
      c.fillStyle = '#2f4560';
      c.fillRect(0, 0, this.wide, this.high);
    } else c.drawImage(this.relief(this.ground), 0, 0, this.wide, this.high);
    c.globalCompositeOperation = 'source-over';
  }
  private paintPictures(
    c: Pen,
    { size, tile }: Pictures,
    [x0, y0, x1, y1]: readonly [number, number, number, number],
    k: number
  ): void {
    const overlap = 0.6 / k;
    for (let j = Math.max(0, Math.floor(y0 / size)); j * size < Math.min(this.high, y1); j++)
      for (let i = Math.max(0, Math.floor(x0 / size)); i * size < Math.min(this.wide, x1); i++) {
        const image = this.load(tile(i, j));
        if (!image) continue;
        const [w, h] = [image.naturalWidth, image.naturalHeight].map(px => (px * size) / PICTURE_PX + overlap);
        c.drawImage(image, i * size, j * size, w!, h!);
      }
  }
  private paintLines(c: Pen, ink: Inks, k: number): void {
    const stroke = (line: Path2D, color: string, width: number) => {
      c.strokeStyle = color;
      c.lineWidth = width / k;
      c.stroke(line);
    };
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.fillStyle = ink.water;
    c.fill(this.lakes);
    stroke(this.lakes, ink.shore, 0.8);
    if (k > FROM.rivers) stroke(this.rivers, ink.river, clamp(k * 1.1, 0.8, 2.6));
    for (const { path: road, width, from } of this.roads) {
      if (k <= from) continue;
      stroke(road, ink.edge, width(k) + 1.2);
      stroke(road, ink.road, width(k));
    }
    if (k > FROM.lifts) {
      c.setLineDash([3.2 / k, 2.6 / k]);
      stroke(this.lifts, ink.lift, 1.3);
    }
    c.setLineDash([7 / k, 4 / k, 1.5 / k, 4 / k]);
    stroke(this.border, ink.border, 1.1);
    c.setLineDash([]);
  }
  private relief(look: GroundLook): HTMLCanvasElement {
    const { cols, rows, cell, heights } = this.data;
    const held = this.reliefs.get(look);
    if (held) return held;
    const made = landPicture({ cols, rows, metres: UNIT_M * cell, at: (i, j) => heights[j * cols + i]! }, look);
    this.reliefs.set(look, made);
    return made;
  }
  /** A picture once it is here. */
  private load(url: string): HTMLImageElement | null {
    const held = this.pictures.get(url);
    if (held) return held.complete && held.naturalWidth ? held : null;
    const image = new Image();
    this.pictures.set(url, image);
    image.onload = () => {
      for (const listener of this.listeners) listener();
    };
    image.src = url;
    return null;
  }
}
/** Land drawn from files instead of tiles, for the sample and for tests. @internal */
export const createSheet = (data: SheetData): Ground => new DrawnLand(data);
