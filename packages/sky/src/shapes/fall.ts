/** What falls out of clouds. */
import { INK } from '../ink.ts';
import { f } from '../math.ts';
import { RULES } from '../rules.ts';
import { LINE } from './line.ts';

/** From one drop of a streak to the next. */
const PITCH = 11;
interface Fall {
  readonly kind: 'rain' | 'snow' | 'sleet' | 'glaze';
  /** mm/h */
  readonly rate: number;
  /** Where flakes turn to drops on the paper, or null when they do not. */
  readonly melt: number | null;
  /** In light colours, on a dark sky. */
  readonly light: boolean;
  readonly gap: number;
}
/** Everything above this height falls as flakes. */
function snowLine({ kind, melt }: Fall): number {
  if (kind === 'snow') return Infinity;
  return kind === 'glaze' ? -Infinity : (melt ?? -Infinity);
}
/** Rain lighter than this stands farther apart, mm/h. */
const LIGHT = 0.5;
function gapFor(rate: number): number {
  if (rate >= RULES.rainHard) return 0.72;
  return rate < LIGHT ? 1.35 : 1;
}
const star = (x: number, y: number, r: number): string =>
  `M${f(x - r)} ${f(y)}h${f(2 * r)}M${f(x - r / 2)} ${f(y - r * 0.87)}l${f(r)} ${f(r * 1.74)}M${f(x + r / 2)} ${f(y - r * 0.87)}l${f(-r)} ${f(r * 1.74)}`;

/** Falling water between two heights: flakes above where it melts, drops below. */
export function fall(x0: number, x1: number, y0: number, y1: number, look: Fall): string {
  const gap = look.gap * gapFor(look.rate);
  const slant = Math.min(0.22, 11 / Math.max(1, y1 - y0));
  const snow = snowLine(look);
  const ice = look.kind === 'glaze' ? INK.no : null;
  let drops = '';
  let flakes = '';
  for (let x = x0 + gap * 0.4, i = 0; x < x1; x += gap, i++)
    for (let y = y0 + ((i * 7) % 5), j = 0; y < y1 - 3; y += PITCH, j++) {
      const at = x - (y - y0) * slant;
      const even = (i + j) % 2 === 0;
      if (y >= snow && !(look.kind === 'sleet' && even)) drops += `M${f(at)} ${f(y)}l-1.3 ${f(Math.min(5.5, y1 - y))}`;
      else if (even) flakes += star(at + ((j * 5) % 3) - 1, y, 2.3);
    }
  const rain = drops
    ? `<path d="${drops}" ${LINE} stroke="${ice ?? (look.light ? INK.rainNight : INK.rain)}" stroke-width="${look.rate >= RULES.rainHard ? 2 : 1.6}"/>`
    : '';
  return flakes
    ? `${rain}<path d="${flakes}" ${LINE} stroke="${look.light ? INK.white : INK.ice}" stroke-width="1.05"/>`
    : rain;
}

/** One snowflake: the sign for freezing. */
export function flake(x: number, y: number, r: number, color: string = INK.ice, width = 1.6): string {
  let d = '';
  for (const arm of [0, Math.PI / 3, (2 * Math.PI) / 3]) {
    const c = Math.cos(arm);
    const s = Math.sin(arm);
    d += `M${f(x - c * r)} ${f(y - s * r)}L${f(x + c * r)} ${f(y + s * r)}`;
    for (const side of [1, -1])
      for (const spread of [0.5, -0.5]) {
        const twig = arm + spread;
        d += `M${f(x + side * c * r * 0.55)} ${f(y + side * s * r * 0.55)}l${f(side * Math.cos(twig) * r * 0.38)} ${f(side * Math.sin(twig) * r * 0.38)}`;
      }
  }
  return `<path d="${d}" ${LINE} stroke="${color}" stroke-width="${width}"/>`;
}
