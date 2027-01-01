import { expect, it } from 'vitest';
import { touchAction } from './preview-scrub-touch.js';
import {
  checkFinalScrubPaint,
  checkScrubSteps,
  createRequestTracker,
  parseScrubOptions,
  scrubPaints,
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

it.each([{ generation: 2 }, { buildId: 'new' }])('keeps every layer on the first selection within a press, even after %j', change => {
  const wind = { ...change, layer: 'wind' };
  const marks = [mark('requested', 10), mark('painted', 12), mark('requested', 14, change),
    mark('wind', 19, { ...wind, wind: { install: 15, uploadMs: 1, prewarmMs: 1 } }), mark('painted', 20, wind)];
  expect(scrubPaints(marks, 9, 30)).toEqual({ frame: 'f001', painted: { lift: 3 } });
});

it('charges the active wind draw for work left at the press, excluding a stale visit', () => {
  const layer = 'wind', load = { start: 3, ready: 8, chunks: [{ start: 5, ready: 7 }] }, grid = { start: 9, ready: 15 };
  const wind = { load, grid, install: 18, uploadMs: 0.2, prewarmMs: 1.5 };
  const revisit = { layer, generation: 2 };
  const marks = [mark('requested', 10), mark('uploaded', 19, { layer }), mark('wind', 20, { layer, wind }), mark('painted', 21, { layer }),
    mark('requested', 30, revisit), mark('uploaded', 32, revisit), mark('wind', 33, { ...revisit, wind: { ...wind, install: 32 } }),
    mark('wind', 34, { layer, wind }), mark('painted', 35, revisit)];
  expect(scrubPaints(marks, 6, 30).wind).toMatchObject({ cache: 'miss', loadMs: 2, decodeMs: 1 });
  expect(scrubPaints(marks, 10, 30).wind).toEqual({
    cache: 'decoded', loadMs: 0, decodeMs: 0, prepareMs: 5, gridMs: 6, requestMs: 0, waitMs: 8, installMs: 1, uploadMs: 0.2, prewarmMs: 1.5, drawMs: 1
  });
  expect(scrubPaints(marks, 30, 40).wind).toMatchObject({ cache: 'grid', prepareMs: 0, waitMs: 2, installMs: 0, drawMs: 1 });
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

it('fails scrub step assertions when presses clamp on a repeated frame or select no hour', () => {
  const advancing = [
    mark('requested', 10, { frame: 'f001', generation: 1 }),
    mark('requested', 105, { frame: 'f002', generation: 2 }),
    mark('requested', 205, { frame: 'f003', generation: 3 }),
    mark('requested', 305, { frame: 'f004', generation: 4 }),
    mark('requested', 405, { frame: 'f005', generation: 5 }),
    mark('requested', 505, { frame: 'f004', generation: 6 })
  ];
  expect(checkScrubSteps(advancing, [100, 200, 300, 400, 500], Infinity)).toEqual({
    ok: true,
    initialFrame: 'f001',
    frames: ['f002', 'f003', 'f004', 'f005', 'f004'],
    distinctFrames: ['f002', 'f003', 'f004', 'f005'],
    errors: []
  });

  // Clamped on initial frame and every subsequent press (reproduces 2-frame fixture clamping at f002):
  const clamped = [
    mark('requested', 10, { frame: 'f002', generation: 1 }),
    mark('requested', 105, { frame: 'f002', generation: 2 }),
    mark('requested', 205, { frame: 'f002', generation: 3 }),
    mark('requested', 305, { frame: 'f002', generation: 4 })
  ];
  const clampedResult = checkScrubSteps(clamped, [100, 200, 300], Infinity);
  expect(clampedResult.ok).toBe(false);
  expect(clampedResult.errors).toEqual([
    'Scrub press 1 clamped on repeated frame f002',
    'Scrub press 2 clamped on repeated frame f002',
    'Scrub press 3 clamped on repeated frame f002'
  ]);

  // Missing av:requested in a press window:
  const missing = [mark('requested', 10, { frame: 'f001', generation: 1 }), mark('requested', 105, { frame: 'f002', generation: 2 })];
  const missingResult = checkScrubSteps(missing, [100, 200], Infinity);
  expect(missingResult.ok).toBe(false);
  expect(missingResult.errors).toEqual(['Scrub press 2 selected no forecast hour']);

  // Gesture-only run:
  expect(checkScrubSteps([], [], Infinity).ok).toBe(true);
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
    requiredLayers: ['lift', 'wind'],
    paintedLayers: ['wind', 'lift'],
    missingLayers: [],
    wrongBuilds: [],
    wrongFrames: [],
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
  expect(neverResult.missingLayers).toEqual(['lift', 'wind']);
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
  expect(mixedBuildResult.missingLayers).toEqual(['wind']);
  expect(mixedBuildResult.wrongBuilds).toEqual(['b-stale']);
  expect(mixedBuildResult.errors).toEqual([
    'Final selected hour f002 painted wrong build (b-stale; expected b1)',
    'Final selected hour f002 missing required layers (wind; painted lift)'
  ]);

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

it('requires active Field and wind agreement on the terminal hour while allowing retained paints and superseded fast-scrub hours', () => {
  // Only rain paints on the terminal hour while Field and wind stay on earlier hours:
  const rainOnly = [
    mark('requested', 100, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'usable-lift-msl' }),
    mark('painted', 120, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'usable-lift-msl' }),
    mark('painted', 130, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'wind' }),
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl' }),
    mark('painted', 240, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'rain' })
  ];
  const rainOnlyResult = checkFinalScrubPaint(rainOnly, [100, 200], Infinity, 'b1');
  expect(rainOnlyResult.ok).toBe(false);
  expect(rainOnlyResult.paintedLayers).toEqual(['rain']);
  expect(rainOnlyResult.missingLayers).toEqual(['usable-lift-msl', 'wind']);

  // Field paints terminal hour, wind never reaches terminal hour:
  const fieldOnly = [
    mark('requested', 100, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'usable-lift-msl' }),
    mark('painted', 120, { frame: 'f001', buildId: 'b1', generation: 1, layer: 'wind' }),
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl' }),
    mark('painted', 240, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl' })
  ];
  expect(checkFinalScrubPaint(fieldOnly, [100, 200], Infinity, 'b1')).toMatchObject({
    ok: false,
    missingLayers: ['wind']
  });
  // When wind is disabled, Field alone is sufficient:
  expect(checkFinalScrubPaint(fieldOnly, [100, 200], Infinity, 'b1', { requireWind: false }).ok).toBe(true);

  // Retained matching (buildId, frame, view) for wind with fresh Field paint passes:
  const retainedWind = [
    mark('requested', 100, { frame: 'f002', buildId: 'b1', generation: 1, layer: 'usable-lift-msl', view: 'v1' }),
    mark('painted', 120, { frame: 'f002', buildId: 'b1', generation: 1, layer: 'wind', view: 'v1' }),
    mark('requested', 200, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl', view: 'v1' }),
    mark('painted', 240, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl', view: 'v1' })
  ];
  expect(checkFinalScrubPaint(retainedWind, [100, 200], Infinity, 'b1')).toMatchObject({
    ok: true,
    paintedLayers: ['wind', 'usable-lift-msl'],
    missingLayers: []
  });

  // Retained paint invalidated by a subsequent av:cleared fails:
  const clearedRetained = [
    ...retainedWind.slice(0, 2),
    mark('cleared', 180, { frame: 'f002', buildId: 'b1', layer: 'wind' }),
    ...retainedWind.slice(2)
  ];
  expect(checkFinalScrubPaint(clearedRetained, [100, 200], Infinity, 'b1')).toMatchObject({
    ok: false,
    missingLayers: ['wind']
  });

  // Superseded intermediate fast-scrub hours (including an earlier generation's 2-rAF tail before final paints) pass:
  const fastScrub = [
    mark('requested', 100, { frame: 'f002', buildId: 'b1', generation: 2, layer: 'usable-lift-msl' }),
    mark('requested', 250, { frame: 'f003', buildId: 'b1', generation: 3, layer: 'usable-lift-msl' }),
    mark('requested', 400, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 410, { frame: 'f003', buildId: 'b1', generation: 3, layer: 'usable-lift-msl' }),
    mark('painted', 450, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 470, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'wind' })
  ];
  expect(checkFinalScrubPaint(fastScrub, [100, 250, 400], Infinity, 'b1')).toMatchObject({
    ok: true,
    frame: 'f004',
    paintedLayers: ['usable-lift-msl', 'wind'],
    missingLayers: [],
    wrongFrames: []
  });

  // Pre-reveal sky sync on the previous frame that is immediately superseded by the terminal frame passes:
  const preRevealSkySync = [
    mark('requested', 400, { frame: 'f004', buildId: 'b1', generation: 6, layer: 'usable-lift-agl' }),
    mark('painted', 405, { frame: 'f005', buildId: 'b1', generation: 0, layer: 'rain' }),
    mark('painted', 450, { frame: 'f004', buildId: 'b1', generation: 6, layer: 'rain' }),
    mark('painted', 455, { frame: 'f004', buildId: 'b1', generation: 6, layer: 'usable-lift-agl' }),
    mark('painted', 480, { frame: 'f004', buildId: 'b1', generation: 6, layer: 'wind' })
  ];
  expect(checkFinalScrubPaint(preRevealSkySync, [400], Infinity, 'b1')).toMatchObject({
    ok: true,
    frame: 'f004',
    paintedLayers: ['rain', 'usable-lift-agl', 'wind'],
    missingLayers: [],
    wrongFrames: []
  });
});

it('fails checkFinalScrubPaint on a late wrong-frame or wrong-build paint after the terminal request', () => {
  // Late wrong-frame upload after terminal request (SelectionTrace emits generation: 0):
  const lateWrongFrame = [
    mark('requested', 200, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 230, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 250, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'wind' }),
    mark('painted', 280, { frame: 'f003', buildId: 'b1', generation: 0, layer: 'wind' })
  ];
  const wrongFrameResult = checkFinalScrubPaint(lateWrongFrame, [200], Infinity, 'b1');
  expect(wrongFrameResult.ok).toBe(false);
  expect(wrongFrameResult.wrongFrames).toEqual(['wind:f003']);
  expect(wrongFrameResult.missingLayers).toEqual(['wind']);
  expect(wrongFrameResult.errors.some(e => e.includes('wrong frame'))).toBe(true);

  // Late wrong-frame paint even on a non-required layer fails:
  const lateRainWrongFrame = [
    mark('requested', 200, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 230, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 250, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'wind' }),
    mark('painted', 280, { frame: 'f003', buildId: 'b1', generation: 0, layer: 'rain' })
  ];
  const lateRainResult = checkFinalScrubPaint(lateRainWrongFrame, [200], Infinity, 'b1');
  expect(lateRainResult.ok).toBe(false);
  expect(lateRainResult.wrongFrames).toEqual(['rain:f003']);

  // Late wrong-build paint on a different frame after terminal request fails:
  const lateWrongBuildDifferentFrame = [
    mark('requested', 200, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 230, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'usable-lift-msl' }),
    mark('painted', 250, { frame: 'f004', buildId: 'b1', generation: 4, layer: 'wind' }),
    mark('painted', 280, { frame: 'f003', buildId: 'b-stale', generation: 0, layer: 'wind' })
  ];
  const lateWrongBuildResult = checkFinalScrubPaint(lateWrongBuildDifferentFrame, [200], Infinity, 'b1');
  expect(lateWrongBuildResult.ok).toBe(false);
  expect(lateWrongBuildResult.wrongBuilds).toEqual(['b-stale']);
  expect(lateWrongBuildResult.wrongFrames).toEqual(['wind:f003']);
});

it('keeps the fixed phone replay separate from the fixture and configurable key and map runs', () => {
  const url = ['--url', 'https://example.com/', '--touch'];
  expect(parseScrubOptions(url).touch).toBe(true);
  expect(parseScrubOptions(['--fixture']).touch).toBe(false);
  expect(() => parseScrubOptions(['--fixture', '--touch'])).toThrow('--url');
  for (const flags of [['--steps', '3'], ['--fast', '1'], ['--gestures']]) {
    expect(() => parseScrubOptions([...url, ...flags])).toThrow('fixed phone sequence');
  }
});

it('times the last visit from selection and release, charging late aborts to their start', () => {
  const layer = 'wind', final = { generation: 3 }, launches = { visible: 5, fitFinal: 5 };
  const result = touchAction('forward', [
    mark('', 1, { name: 'pointerdown' }), mark('requested', 2), mark('painted', 3, { layer }),
    mark('requested', 4, { frame: 'f002', generation: 2 }), mark('cleared', 5, { layer }),
    mark('', 11, { name: 'touchend' }), mark('requested', 20, final), mark('painted', 21, { layer }),
    { ...mark('launches', 22, { ...final, buildId: 'old' }), launches },
    mark('painted', 24, { ...final, layer }), mark('requested', 26, { generation: 4 }),
    { ...mark('launches', 29, { generation: undefined }), launches }
  ], [
    { at: 3, wind: true, received: 41, failed: 'net::ERR_ABORTED' },
    { at: 12, wind: true, received: 55, finished: 66 },
    { at: 20, wind: false, received: 72, finished: 89 },
    { at: 34, wind: true, received: 0 }
  ], 0, 32);
  expect(result).toMatchObject({
    frame: 'f001', selectionAfterReleaseMs: 9, windClears: 1,
    release: { wind: 13, launches: 18 }, selection: { wind: 4, launches: 9 },
    contact: { starts: 1, aborted: 1, partialBytes: 41, completedBytes: 0 },
    coast: { starts: 1, aborted: 0, partialBytes: 0, completedBytes: 66 },
    api: { starts: 3, unfinished: 0, partialBytes: 41, completedBytes: 155 }
  });
});
