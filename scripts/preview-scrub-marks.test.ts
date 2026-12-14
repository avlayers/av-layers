import { expect, it } from 'vitest';
import {
  checkFinalScrubPaint,
  createRequestTracker,
  parseScrubOptions,
  scrubPaints,
  scrubUrl,
  type ScrubMark
} from './preview-scrub-marks.js';

const mark = (name: string, at: number, change: Partial<ScrubMark> = {}): ScrubMark => ({
  name: `av:${name}`,
  at,
  frame: 'f001',
  layer: 'lift',
  buildId: 'b',
  view: 'v',
  generation: 1,
  ...change
});

it('fences late paints and repeated frame visits by input, build and generation', () => {
  const marks = [mark('requested', 10), mark('painted', 25), mark('requested', 30, { generation: 2 }),
    mark('painted', 32), mark('painted', 34, { generation: 2, buildId: 'old' }), mark('painted', 40, { generation: 2, view: 'wind-box', layer: 'wind' })];
  expect(scrubPaints(marks, 10, 20)).toEqual({ frame: 'f001', painted: {} });
  expect(scrubPaints(marks, 30, 50)).toEqual({ frame: 'f001', painted: { wind: 10 } });
});

it('parses full and reduced profiles while preserving existing CLI flags', () => {
  const defaults = parseScrubOptions(['--url', 'https://preview.example/']);
  expect(defaults).toMatchObject({ url: 'https://preview.example/', fixture: false, profile: 'full', steps: 4, fast: 6, gestures: false });

  const reduced = parseScrubOptions(['--fixture', '--profile', 'reduced', '--steps', '2', '--fast', '3', '--gestures']);
  expect(reduced).toMatchObject({ url: null, fixture: true, profile: 'reduced', steps: 2, fast: 3, gestures: true });

  expect(() => parseScrubOptions([])).toThrow('Usage:');
  expect(() => parseScrubOptions(['--url', 'https://preview.example/', '--fixture'])).toThrow('not both');
  expect(() => parseScrubOptions(['--fixture', '--profile', 'ultra'])).toThrow('Invalid --profile');
  expect(() => parseScrubOptions(['--fixture', '--steps', '0', '--fast', '0'])).toThrow('Invalid scrub options');
  expect(() => parseScrubOptions(['--fixture', '--bogus'])).toThrow('Unknown option --bogus');
  expect(() => parseScrubOptions(['--url', '--fixture'])).toThrow('Missing value for --url');
});

it('builds scrub URLs with explicit renderQuality and benchObserver parameters', () => {
  expect(scrubUrl('https://preview.example/?model=gfs', 'full')).toBe('https://preview.example/?model=gfs&benchObserver=1&renderQuality=full');
  expect(scrubUrl('https://preview.example/?renderQuality=full', 'reduced')).toBe('https://preview.example/?renderQuality=reduced&benchObserver=1');
});

it('keeps quiet() false while HTTP requests remain in flight', () => {
  let now = 1_000;
  const tracker = createRequestTracker(() => now);
  const reqA = {}, reqB = {}, dataReq = {};

  tracker.onStart(dataReq, 'data:image/png;base64,abc');
  expect(tracker.inFlight()).toBe(0);

  tracker.onStart(reqA, 'https://api.example/v1/models/gfs/runs/b1/data/f001/wind/0');
  tracker.onStart(reqB, 'https://api.example/v1/models/gfs/runs/b1/samples');
  expect(tracker.inFlight()).toBe(2);

  // Even after 10 s with no new events, in-flight requests prevent quiet().
  now = 11_000;
  expect(tracker.isQuiet(1_500)).toBe(false);

  tracker.onEnd(reqA, 'https://api.example/v1/models/gfs/runs/b1/data/f001/wind/0');
  now = 15_000;
  expect(tracker.inFlight()).toBe(1);
  expect(tracker.isQuiet(1_500)).toBe(false);

  tracker.onEnd(reqB, 'https://api.example/v1/models/gfs/runs/b1/samples');
  expect(tracker.inFlight()).toBe(0);
  expect(tracker.isQuiet(1_500)).toBe(false);

  now = 16_499;
  expect(tracker.isQuiet(1_500)).toBe(false);
  now = 16_500;
  expect(tracker.isQuiet(1_500)).toBe(true);
});

it('verifies that the final selected hour paints with the expected build', () => {
  const okMarks = [
    mark('requested', 100, { frame: 'f001', buildId: 'b1', generation: 1 }),
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2 }),
    mark('painted', 240, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'wind' }),
    mark('painted', 260, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'lift' })
  ];
  expect(checkFinalScrubPaint(okMarks, [100, 200], Infinity, 'b1')).toEqual({
    ok: true,
    frame: 'f002',
    buildId: 'b1',
    generation: 2,
    paintedLayers: ['wind', 'lift'],
    wrongBuilds: [],
    errors: []
  });

  // Never painted:
  const neverPainted = [
    mark('requested', 100, { frame: 'f001', buildId: 'b1', generation: 1 }),
    mark('painted', 120, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'wind' }),
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2 })
  ];
  const neverResult = checkFinalScrubPaint(neverPainted, [100, 200], Infinity, 'b1');
  expect(neverResult.ok).toBe(false);
  expect(neverResult.errors[0]).toContain('never painted');

  // Painted wrong build (SelectionTrace emits generation: 0 when buildId mismatches requested):
  const wrongBuildMarks = [
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2 }),
    mark('painted', 240, { frame: 'f002', buildId: 'b-stale', generation: 0, layer: 'wind' })
  ];
  const wrongBuildResult = checkFinalScrubPaint(wrongBuildMarks, [200], Infinity, 'b1');
  expect(wrongBuildResult.ok).toBe(false);
  expect(wrongBuildResult.wrongBuilds).toEqual(['b-stale']);
  expect(wrongBuildResult.errors.some(e => e.includes('wrong build'))).toBe(true);

  // Mixed-layer case: one layer paints expected build, another paints a wrong build with generation: 0:
  const mixedBuildMarks = [
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2 }),
    mark('painted', 230, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'lift' }),
    mark('painted', 245, { frame: 'f002', buildId: 'b-stale', generation: 0, layer: 'wind' })
  ];
  const mixedBuildResult = checkFinalScrubPaint(mixedBuildMarks, [200], Infinity, 'b1');
  expect(mixedBuildResult.ok).toBe(false);
  expect(mixedBuildResult.paintedLayers).toEqual(['lift']);
  expect(mixedBuildResult.wrongBuilds).toEqual(['b-stale']);
  expect(mixedBuildResult.errors).toEqual(['Final selected hour f002 painted wrong build (b-stale; expected b1)']);

  // Requested build mismatches expected fixture build:
  const mismatchReq = [
    mark('requested', 200, { frame: 'f002', buildId: 'b-other', generation: 2 }),
    mark('painted', 240, { frame: 'f002', buildId: 'b-other', generation: 2, layer: 'wind' })
  ];
  const mismatchResult = checkFinalScrubPaint(mismatchReq, [200], Infinity, 'b1');
  expect(mismatchResult.ok).toBe(false);
  expect(mismatchResult.errors.some(e => e.includes('expected b1'))).toBe(true);

  // No hour requested at all:
  expect(checkFinalScrubPaint([], [100], Infinity, 'b1').ok).toBe(false);

  // Gesture-only run (no presses):
  expect(checkFinalScrubPaint([], [], Infinity, 'b1').ok).toBe(true);
});
