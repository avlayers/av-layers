/** Substitutes for canvas and WebGL. A 2D canvas records what is drawn on it; WebGL draws nothing. */
import { RecordedPath, recordingCanvas, type Ink } from '../../../packages/map/test/canvas.ts';
import { emptyWebgl } from '../../../packages/map/test/webgl.ts';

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

/** Adds what happy-dom lacks: canvases, animations, and for every element the size of the page. */
export function furnish(page: { readonly w: number; readonly h: number }): void {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement, kind: string) {
      if (kind === '2d') return recorded(this).c;
      return kind === 'webgl' ? emptyWebgl(this) : null;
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
    clientWidth: { configurable: true, get: () => page.w },
    clientHeight: { configurable: true, get: () => page.h }
  });
  Object.assign(globalThis, { Path2D: RecordedPath });
}
