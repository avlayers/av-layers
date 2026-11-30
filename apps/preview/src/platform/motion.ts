/** True when the viewer asked for less motion (`prefers-reduced-motion: reduce`). */
export function prefersReducedMotion(view: Pick<Window, 'matchMedia'> | null | undefined = globalThis.window): boolean {
  return typeof view?.matchMedia === 'function' && view.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
