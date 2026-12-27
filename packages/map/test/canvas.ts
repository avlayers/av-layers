/** A 2D context that records what is drawn, in px of the canvas, for tests of directions, places and colours. */

type Point = readonly [x: number, y: number];
type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
const UNCHANGED: Matrix = [1, 0, 0, 1, 0, 0];
const applied = ([a, b, c, d, e, f]: Matrix, [x, y]: Point): Point => [a * x + c * y + e, b * x + d * y + f];
function product(m: Matrix, [a, b, c, d, e, f]: Matrix): Matrix {
  const [x, y] = applied(m, [e, f]);
  return [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, x, y];
}

/** Numbers of each command of a path. The last two, or the only one, are the end of the segment. */
const SIZES: Readonly<Record<string, number>> = { M: 2, L: 2, T: 2, V: 1, H: 1, C: 6, S: 4, Q: 4, A: 7 };
/** Records the ends of the segments of a path, without the shape of curves. */
export class RecordedPath {
  readonly points: Point[] = [];
  constructor(d: unknown = '') {
    let [x, y] = [0, 0];
    for (const [, letter = '', rest = ''] of String(d).matchAll(/([a-z])([^a-z]*)/gi)) {
      const command = letter.toUpperCase();
      const isRelative = letter !== command;
      const numbers = [...rest.matchAll(/-?\d*\.?\d+/g)].map(Number);
      const size = SIZES[command] ?? Infinity;
      for (let i = 0; i + size <= numbers.length; i += size) {
        const last = numbers[i + size - 1]!;
        if (command !== 'V') x = (isRelative ? x : 0) + (command === 'H' ? last : numbers[i + size - 2]!);
        if (command !== 'H') y = (isRelative ? y : 0) + last;
        this.points.push([x, y]);
      }
    }
  }
  moveTo(x: number, y: number): void {
    this.points.push([x, y]);
  }
  lineTo(x: number, y: number): void {
    this.points.push([x, y]);
  }
  quadraticCurveTo(_x: number, _y: number, x: number, y: number): void {
    this.points.push([x, y]);
  }
  arc(x: number, y: number): void {
    this.points.push([x, y]);
  }
  roundRect(x: number, y: number, w: number, h: number): void {
    this.points.push([x, y], [x + w, y + h]);
  }
  addPath(path: RecordedPath): void {
    this.points.push(...path.points);
  }
  closePath(): void {}
}

/** One stroke, fill or text. */
export interface Ink {
  readonly kind: 'stroke' | 'fill' | 'text';
  readonly color: string;
  readonly width: number;
  readonly opacity: number;
  readonly points: readonly Point[];
  readonly text?: string;
}
type Style = Record<string, unknown>;
const picture = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8ClampedArray(Math.max(0, Math.round(width) * Math.round(height) * 4))
});
const gradient = () => ({ addColorStop() {} });
const nothing = (): void => {};
/** Width of a letter, px. The exact value does not matter. */
const LETTER = 7;

/** The first ink is dropped after this many, because the canvas of the wind trails is never cleared. */
const MAX_INK = 5000;
interface Recorded {
  readonly c: CanvasRenderingContext2D;
  /** Emptied when the canvas is cleared. */
  readonly ink: Ink[];
  readonly images: ImageData[];
}
export function recordingCanvas(canvas: unknown = null): Recorded {
  const ink: Ink[] = [];
  const images: ImageData[] = [];
  const saved: { readonly matrix: Matrix; readonly style: Style }[] = [];
  let matrix = UNCHANGED;
  let style: Style = { globalAlpha: 1, canvas };
  let path = new RecordedPath();
  const add = (kind: Ink['kind'], { points }: RecordedPath, more: Partial<Ink> = {}): void => {
    const color = String(style[kind === 'stroke' ? 'strokeStyle' : 'fillStyle']);
    const { lineWidth, globalAlpha } = style;
    const by = matrix;
    const drawn = points.slice();
    ink.push({
      ...{ kind, color, width: Number(lineWidth), opacity: Number(globalAlpha), ...more },
      /* few of them are read */
      get points() {
        return drawn.map(at => applied(by, at));
      }
    });
    if (ink.length > MAX_INK) ink.shift();
  };
  const change = (by: Matrix): void => {
    matrix = product(matrix, by);
  };
  const calls: Style = {
    save: () => saved.push({ matrix, style: { ...style } }),
    restore() {
      const last = saved.pop();
      if (last) ({ matrix, style } = last);
    },
    setTransform(...by: Matrix) {
      matrix = by;
    },
    resetTransform() {
      matrix = UNCHANGED;
    },
    translate: (x: number, y: number) => change([1, 0, 0, 1, x, y]),
    scale: (x: number, y: number) => change([x, 0, 0, y, 0, 0]),
    rotate: (by: number) => change([Math.cos(by), Math.sin(by), -Math.sin(by), Math.cos(by), 0, 0]),
    clearRect() {
      ink.length = 0;
    },
    beginPath() {
      path = new RecordedPath();
    },
    moveTo: (x: number, y: number) => path.moveTo(x, y),
    lineTo: (x: number, y: number) => path.lineTo(x, y),
    quadraticCurveTo: (a: number, b: number, x: number, y: number) => path.quadraticCurveTo(a, b, x, y),
    arc: (x: number, y: number) => path.arc(x, y),
    roundRect: (x: number, y: number, w: number, h: number) => path.roundRect(x, y, w, h),
    stroke: (own?: RecordedPath) => add('stroke', own ?? path),
    fill: (own?: unknown) => add('fill', own instanceof RecordedPath ? own : path),
    fillText: (text: string, x: number, y: number) => add('text', new RecordedPath(`M${x} ${y}`), { text }),
    measureText: (text: string) => ({ width: text.length * LETTER }),
    createImageData: picture,
    putImageData: (image: ImageData) => images.push(image),
    getImageData: (_x: number, _y: number, w: number, h: number) => picture(w, h),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    createPattern: () => null
  };
  const c = new Proxy(calls, {
    get: (own, key: string) => own[key] ?? style[key] ?? nothing,
    set(_own, key: string, value) {
      style[key] = value;
      return true;
    }
  });
  return { c: c as unknown as CanvasRenderingContext2D, ink, images };
}
