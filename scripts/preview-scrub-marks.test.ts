import { expect, it } from 'vitest';
import { scrubPaints, type ScrubMark } from './preview-scrub-marks.js';

it('fences late paints and repeated frame visits by input, build and generation', () => {
  const mark = (name: string, at: number, change: Partial<ScrubMark> = {}): ScrubMark => ({ name: `av:${name}`, at, frame: 'f001', layer: 'lift', buildId: 'b', view: 'v', generation: 1, ...change });
  const marks = [mark('requested', 10), mark('painted', 25), mark('requested', 30, { generation: 2 }),
    mark('painted', 32), mark('painted', 34, { generation: 2, buildId: 'old' }), mark('painted', 40, { generation: 2, view: 'wind-box', layer: 'wind' })];
  expect(scrubPaints(marks, 10, 20)).toEqual({ frame: 'f001', painted: {} });
  expect(scrubPaints(marks, 30, 50)).toEqual({ frame: 'f001', painted: { wind: 10 } });
});
