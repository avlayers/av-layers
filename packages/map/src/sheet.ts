/** Land drawn on a canvas from heights and lines, without tiles, network and WebGL. For the sample region and for tests. */
import { metresPerUnit, type Pos } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { land, plainLand, type LandName, type LandTheme } from '@av/tokens';
import { toScreen, type Size, type View } from './camera.ts';
import { landPicture } from './land.ts';
import type { Name } from './names.ts';
import type { Credit, Ground } from './stage.ts';

/** Lines as differences in tenths of a unit from the corner of the land. */
type Lines = readonly (readonly number[])[];
interface SheetData {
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
}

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
/** The buttons over the map and a mark below them, px. */
const UNDER_BUTTONS = 110;
/** Zooms from which rivers, roads, small roads and lifts are drawn, pixels for each unit. */
const FROM = { rivers: 0.55, roads: 0.5, small: 1.5, lifts: 1.9 };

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
  private readonly reliefs = new Map<LandName, HTMLCanvasElement>();
  private ground: LandName = plainLand;
  private density = 1;

  constructor(data: SheetData) {
    this.data = data;
    this.credits = data.credits;
    const [x, y] = data.corner;
    this.wide = data.cols * data.cell;
    this.high = data.rows * data.cell;
    this.range = { box: [x, y, x + this.wide, y + this.high], min: 0.3, max: 14, over: UNDER_BUTTONS };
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
  look(next: LandName): void {
    this.ground = next;
  }
  names(): readonly Name[] {
    return this.data.names;
  }
  destroy(): void {
    this.el.remove();
  }
  draw(view: View, size: Size): void {
    this.paint(this.pen, view, size, this.density);
  }
  picture([x0, y0, x1, y1]: readonly [number, number, number, number], px: number): HTMLCanvasElement {
    const own = Object.assign(document.createElement('canvas'), { width: px, height: px });
    const pen = own.getContext('2d', { alpha: false })!;
    const view = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: px / (x1 - x0) };
    this.paint(pen, view, { w: px, h: px, below: 0 }, 1);
    /* others draw on it, in px */
    pen.resetTransform();
    return own;
  }

  private paint(c: Pen, view: View, size: Size, density: number): void {
    const { k } = view;
    const colors = land[this.ground];
    const [left, top] = toScreen(view, size, ...this.data.corner);
    c.setTransform(density, 0, 0, density, 0, 0);
    c.fillStyle = colors.back;
    c.fillRect(0, 0, size.w, size.h);
    c.imageSmoothingQuality = 'high';
    /* units of the land from here on */
    c.setTransform(density * k, 0, 0, density * k, density * left, density * top);
    c.drawImage(this.relief(this.ground), 0, 0, this.wide, this.high);
    this.paintLines(c, colors, k);
  }
  private paintLines(c: Pen, colors: LandTheme, k: number): void {
    const stroke = (line: Path2D, color: string, width: number) => {
      c.strokeStyle = color;
      c.lineWidth = width / k;
      c.stroke(line);
    };
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.fillStyle = colors.water;
    c.fill(this.lakes);
    stroke(this.lakes, colors.shore, 0.8);
    if (k > FROM.rivers) stroke(this.rivers, colors.river, clamp(k * 1.1, 0.8, 2.6));
    for (const { path: road, width, from } of this.roads) {
      if (k <= from) continue;
      stroke(road, colors.roadEdge, width(k) + 1.2);
      stroke(road, colors.road, width(k));
    }
    if (k > FROM.lifts) {
      c.setLineDash([3.2 / k, 2.6 / k]);
      stroke(this.lifts, colors.aerialway, 1.3);
    }
    c.setLineDash([7 / k, 4 / k, 1.5 / k, 4 / k]);
    stroke(this.border, colors.border, 1.1);
    c.setLineDash([]);
  }
  private relief(look: LandName): HTMLCanvasElement {
    const { corner, cols, rows, cell, heights } = this.data;
    const cached = this.reliefs.get(look);
    if (cached) return cached;
    const metres = metresPerUnit(corner[1] + this.high / 2) * cell;
    const made = landPicture({ cols, rows, metres, at: (i, j) => heights[j * cols + i]! }, look);
    this.reliefs.set(look, made);
    return made;
  }
}
/** Land drawn from files instead of tiles, for the sample and for tests. @internal */
export const createSheet = (data: SheetData): Ground => new DrawnLand(data);
