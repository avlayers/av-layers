/** Substitutes for canvas and WebGL. A 2D canvas records what is drawn on it; WebGL draws nothing. */
import { RecordedPath, recordingCanvas, type Ink } from '../../../packages/map/test/canvas.ts';

const nothing = (): void => {};
const canvases = new WeakMap<HTMLCanvasElement, ReturnType<typeof recordingCanvas>>();
function recorded(canvas: HTMLCanvasElement): ReturnType<typeof recordingCanvas> {
  const own = canvases.get(canvas) ?? recordingCanvas(canvas);
  canvases.set(canvas, own);
  return own;
}
/** What is drawn on a canvas since it was cleared, and the pictures that were put on it. */
export const inkOn = (canvas: HTMLCanvasElement): readonly Ink[] => recorded(canvas).ink;
export const imagesOn = (canvas: HTMLCanvasElement): readonly ImageData[] => recorded(canvas).images;

/** Constants are numbers, `create…` returns an object, and all other calls return true. */
function answerOf(name: string): unknown {
  if (/^[A-Z][A-Z0-9_]+$/.test(name)) return 1;
  return name.startsWith('create') ? () => ({}) : () => true;
}
function card(canvas: HTMLCanvasElement): WebGLRenderingContext {
  const known: Record<string, unknown> = {
    canvas,
    getExtension: () => null,
    getAttribLocation: () => 0,
    getError: () => 0,
    isContextLost: () => false,
    checkFramebufferStatus: () => 1,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => ''
  };
  return new Proxy(known, {
    get: (own, key) => (key in own ? own[key as string] : answerOf(String(key)))
  }) as unknown as WebGLRenderingContext;
}
/** Adds what happy-dom lacks: canvases, animations, and a size for every element. */
export function furnish(w: number, h: number): void {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement, kind: string) {
      if (kind === '2d') return recorded(this).c;
      return kind === 'webgl' ? card(this) : null;
    }
  });
  const animation = {
    cancel: nothing,
    finish: nothing,
    finished: Promise.resolve(),
    onfinish: null,
    addEventListener: nothing
  };
  Object.assign(Element.prototype, {
    animate: () => ({ ...animation }),
    getAnimations: () => [],
    setPointerCapture: nothing,
    scrollIntoView: nothing
  });
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => w },
    clientHeight: { configurable: true, get: () => h }
  });
  Object.assign(globalThis, { Path2D: RecordedPath });
}
