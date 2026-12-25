/** Named animations. A new one replaces a running one of the same name. */
import { nextFrame } from './frames.ts';
import { S } from './state.ts';

const running = new Map<string, object>();
const easeOut = (u: number): number => 1 - (1 - u) ** 3;
const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Reduced motion, by the settings of the device or in tests. The styles read it from `data-still`. */
export const isStill = (): boolean => S.still || prefersReducedMotion() || typeof requestAnimationFrame !== 'function';

export function animate(
  name: string,
  ms: number,
  step: (share: number) => void,
  done?: () => void,
  ease: (u: number) => number = easeOut
): void {
  const id = {};
  running.set(name, id);
  const finish = () => {
    running.delete(name);
    done?.();
  };
  if (isStill() || ms < 20) {
    step(1);
    finish();
    return;
  }
  const from = performance.now();
  const frame = (now: number): void => {
    if (running.get(name) !== id) return;
    const u = Math.min(1, Math.max(0, (now - from) / ms));
    step(ease(u));
    if (u < 1) nextFrame(frame);
    else finish();
  };
  nextFrame(frame);
}
export const stopAnimation = (name: string): void => {
  running.delete(name);
};
export const isAnimating = (name: string): boolean => running.has(name);
