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
export function drawConvergence(stage: Stage): void {
  const lines = (S.map.meeting && valueOf(linesReading('meeting'))?.lines) || [];
  if (!lines.length) return;
  const c = stage.sheet('lines');
  c.save();
  c.lineCap = 'round';
  for (const { points } of lines) {
    if (!points.length) continue;
    traceSmooth(
      c,
      points.map(at => stage.at(...at))
    );
    strokeOn(c, drawn.convergence);
  }
  c.restore();
}
