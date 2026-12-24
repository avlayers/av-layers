/** Named animations: a new one with the same name takes over from where the old one is. Nothing moves for people who asked for that. */
import { S } from './state.ts';

const running = new Map<string, object>();
const out = (u: number): number => 1 - (1 - u) ** 3;
export const inOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const asked = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const calm = (): boolean => S.still || asked() || typeof requestAnimationFrame !== 'function';

export function animate(
  name: string,
  ms: number,
  step: (share: number) => void,
  done?: () => void,
  ease: (u: number) => number = out
): void {
  const id = {};
  running.set(name, id);
  const finish = () => {
    running.delete(name);
    done?.();
  };
  if (calm() || ms < 20) {
    step(1);
    finish();
    return;
  }
  const from = performance.now();
  const frame = (now: number): void => {
    if (running.get(name) !== id) return;
    const u = Math.min(1, Math.max(0, (now - from) / ms));
    step(ease(u));
    if (u < 1) requestAnimationFrame(frame);
    else finish();
  };
  requestAnimationFrame(frame);
}
export const halt = (name: string): void => {
  running.delete(name);
};
