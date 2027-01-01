/** Convergence lines on the forecast map. */
import { valueOf } from '@av/feed';
import { strokeOn, type Stage } from '@av/map';
import { S } from '@av/state';
import { drawn } from '@av/tokens';
import { linesReading } from './fields.ts';

type Screen = readonly [x: number, y: number];

/** A smooth line with the points as its control points. */
function traceSmooth(c: CanvasRenderingContext2D, line: readonly Screen[]): void {
  c.beginPath();
  line.forEach(([x, y], i) => {
    const before = line[i - 1];
    if (before) c.quadraticCurveTo(...before, (before[0] + x) / 2, (before[1] + y) / 2);
    else c.moveTo(x, y);
  });
  c.lineTo(...line.at(-1)!);
}
/** Thin lines, then the glows of strong ones, then their cores, so no glow covers a line above it. A strong line's value is 1. */
export function drawConvergence(stage: Stage): void {
  const lines = (S.map.meeting && valueOf(linesReading('meeting'))?.lines) || [];
  if (!lines.length) return;
  const c = stage.sheet('lines');
  const { thin, strong, glow } = drawn.convergence;
  c.save();
  c.lineCap = 'round';
  for (const [bold, stroke] of [
    [false, thin],
    [true, glow],
    [true, strong]
  ] as const)
    for (const { points, value } of lines) {
      if (!points.length || (value === 1) !== bold) continue;
      traceSmooth(
        c,
        points.map(at => stage.at(...at))
      );
      strokeOn(c, stroke);
    }
  c.restore();
}
