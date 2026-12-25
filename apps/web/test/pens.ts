/** Substitutes for canvas and WebGL that draw nothing. */

const picture = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8ClampedArray(Math.max(0, Math.round(width) * Math.round(height) * 4))
});
const gradient = () => ({ addColorStop() {} });
const nothing = (): void => {};
/** Width of a letter, px. The exact value does not matter. */
const LETTER = 7;
/** Draws nothing, but measures text. */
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
/** Paths are used for hit tests only, which no test needs. */
const outline = new Proxy(class {}, { construct: () => new Proxy({}, { get: () => nothing }) });

/** Adds what happy-dom lacks: canvases, animations, and a size for every element. */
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
