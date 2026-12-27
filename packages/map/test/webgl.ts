/** A WebGL context that draws nothing, for tests without a graphics card. */

const answers = {
  getExtension: () => null,
  getAttribLocation: () => 0,
  getError: () => 0,
  isContextLost: () => false,
  checkFramebufferStatus: () => 1,
  getShaderInfoLog: () => '',
  getProgramInfoLog: () => ''
};
/** Constants are numbers, `create…` returns an object, and all other calls return true. */
function answerOf(name: string): unknown {
  if (/^[A-Z][A-Z0-9_]+$/.test(name)) return 1;
  return name.startsWith('create') ? () => ({}) : () => true;
}
export function emptyWebgl(canvas: HTMLCanvasElement, own: Record<string, unknown> = {}): WebGLRenderingContext {
  const known: Record<string, unknown> = { canvas, ...answers, ...own };
  return new Proxy(known, {
    get: (all, key) => (key in all ? all[key as string] : answerOf(String(key)))
  }) as unknown as WebGLRenderingContext;
}
