/** Rain, snow and ice. */
import { f } from '../math.ts';
import { RULES } from '../rules.ts';
import { path } from '../svg.ts';

/** Between the drops of a streak, px. */
const PITCH = 11;
interface Fall {
  readonly kind: 'rain' | 'snow' | 'sleet' | 'freezing-rain';
  /** mm/h */
  readonly rate: number;
  /** Height on the paper where flakes turn to drops, or null. */
  readonly melt: number | null;
  /** On a dark sky, whatever the look of the page. */
  readonly dark?: boolean;
  /** Between streaks of moderate rain, px. */
  readonly gap: number;
}
/** Above this height on the paper everything falls as flakes. */
function snowLine({ kind, melt }: Fall): number {
  if (kind === 'snow') return Infinity;
  return kind === 'freezing-rain' ? -Infinity : (melt ?? -Infinity);
}
/** mm/h */
const LIGHT = 0.5;
/** The space between streaks for each strength, relative to moderate rain. */
const GAPS = { light: 1.35, moderate: 1, hard: 0.72 } as const;
/** How rain of a rate is drawn. */
export function strengthOf(rate: number): keyof typeof GAPS {
  if (rate >= RULES.rainHard) return 'hard';
  return rate < LIGHT ? 'light' : 'moderate';
}
const star = (x: number, y: number, r: number): string =>
  `M${f(x - r)} ${f(y)}h${f(2 * r)}M${f(x - r / 2)} ${f(y - r * 0.87)}l${f(r)} ${f(r * 1.74)}M${f(x + r / 2)} ${f(y - r * 0.87)}l${f(-r)} ${f(r * 1.74)}`;

export function fall(x0: number, x1: number, y0: number, y1: number, look: Fall): string {
  const strength = strengthOf(look.rate);
  const gap = look.gap * GAPS[strength];
  const slant = Math.min(0.22, 11 / Math.max(1, y1 - y0));
  const snow = snowLine(look);
  let drops = '';
  let flakes = '';
  for (let x = x0 + gap * 0.4, i = 0; x < x1; x += gap, i++)
    for (let y = y0 + ((i * 7) % 5), j = 0; y < y1 - 3; y += PITCH, j++) {
      const at = x - (y - y0) * slant;
      const even = (i + j) % 2 === 0;
      if (y >= snow && !(look.kind === 'sleet' && even)) drops += `M${f(at)} ${f(y)}l-1.3 ${f(Math.min(5.5, y1 - y))}`;
      else if (even) flakes += star(at + ((j * 5) % 3) - 1, y, 2.3);
    }
  const on = look.dark ? 'dark' : null;
  const rain =
    drops && path('rain', drops, { hard: strength === 'hard', freezing: look.kind === 'freezing-rain', look: on });
  return rain + (flakes && path('snow', flakes, { look: on }));
}

/** A snowflake, the sign for freezing. */
export function flake(x: number, y: number, r: number): string {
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
  return path('flake', d);
}
