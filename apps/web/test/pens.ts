/** A page without pixels: pens and a graphics card that say yes to everything and show nothing. */

const picture = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8ClampedArray(Math.max(0, Math.round(width) * Math.round(height) * 4))
});
const gradient = () => ({ addColorStop() {} });
const nothing = (): void => {};
/** Pixels of a letter: only that words have a width counts. */
const LETTER = 7;
/** Draws nothing, but knows how wide words are. */
function pen(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const known: Record<string, unknown> = {
    canvas,
    measureText: (text: string) => ({ width: text.length * LETTER }),
    createImageData: picture,
    getImageData: (_x: number, _y: number, w: number, h: number) => picture(w, h),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    createPattern: () => null
  };
  return new Proxy(known, {
    get: (own, key) => (key in own ? own[key as string] : nothing),
    set: (own, key, value) => {
      own[key as string] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
}

/** Names in capitals are numbers, what is created is an object, and every other question gets a yes. */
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
/** Outlines are kept for hit tests only, which no test asks for. */
const outline = new Proxy(class {}, { construct: () => new Proxy({}, { get: () => nothing }) });

/** Gives the page what happy-dom leaves out: canvases, animations, and a size for every element. */
export function furnish(w: number, h: number): void {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement, kind: string) {
      if (kind === '2d') return pen(this);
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
  if (!('Path2D' in globalThis)) Object.assign(globalThis, { Path2D: outline });
}
