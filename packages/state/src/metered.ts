/** Whether loading ahead can cost the pilot data. */
import { connection } from './net.ts';

const FREE = new Set(['wifi', 'ethernet']);
const UNTOLD = new Set(['unknown', 'other']);
/** A link that can cost the pilot data: mobile, or not told on a touch screen, as on an iPhone. */
export function isMeteredLink(): boolean {
  const { type } = connection();
  if (type && !UNTOLD.has(type)) return !FREE.has(type);
  return globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
}
