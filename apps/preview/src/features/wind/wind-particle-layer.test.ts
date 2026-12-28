import { Layer } from '@deck.gl/core';
import { afterEach, expect, it, vi } from 'vitest';
import type { WindPreparedGrid } from '@av/client/wind';

const runs = vi.hoisted(() => ({ count: 0, vertexArrays: 0, draws: [] as Record<string, unknown>[] }));

vi.mock('@luma.gl/engine', () => {
  class Model {
    private latest: Record<string, unknown> = {};
    shaderInputs = { setProps: (props: Record<string, unknown>) => { this.latest = props; } };
    vertexArray = { destroy: () => { runs.vertexArrays++; } };
    setAttributes() {} setBindings() {} setInstanceCount() {}
    draw() { runs.draws.push(this.latest); }
    destroy() {}
  }
  return {
    Model,
    Geometry: class {},
    BufferTransform: class { model = new Model(); transformFeedback = { setBuffers() {}, destroy() {} }; run() { runs.count++; } destroy() {} }
  };
});

afterEach(() => { runs.count = 0; runs.vertexArrays = 0; runs.draws = []; delete (globalThis as { __avWindProfile?: unknown }).__avWindProfile; vi.useRealTimers(); vi.resetModules(); });

async function renderer(search: string, webdriver = true) {
  vi.stubGlobal('navigator', { webdriver });
  vi.stubGlobal('location', { search });
  return (await import('./wind-particle-layer')).isSoftwareOrAutomatedRenderer();
}

it('reduces quality under automation unless the page loaded with the full render profile', async () => {
  expect(await renderer('?model=gfs')).toBe(true);
  vi.resetModules();
  expect(await renderer('?model=gfs&renderQuality=full')).toBe(false);
  vi.resetModules();
  expect(await renderer('?renderQuality=reduced')).toBe(true);
  vi.resetModules();
  expect(await renderer('?renderQuality=reduced', false)).toBe(true);
});

function device() {
  const calls = { buffers: 0, textures: 0, copies: [] as Uint8Array[], writes: 0 };
  const texture = (width: number, height: number) => ({ width, height, copyImageData: ({ data }: { data: Uint8Array }) => { calls.copies.push(data); }, destroy() {} });
  return {
    calls,
    device: {
      createBuffer: () => { calls.buffers++; return { write: () => { calls.writes++; }, destroy() {} }; },
      createTexture: ({ width, height }: { width: number; height: number }) => { calls.textures++; return texture(width, height); },
      createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}), destroy() {} }),
      submit() {}
    }
  };
}

const grid = (serial: number, size: number, value: number): WindPreparedGrid => ({ bounds: [0, 0, 1, 1], data: new Uint8Array(size * size * 4).fill(value), size, height: 'surface', key: 'same', serial });

async function layerWith(paused = true) {
  vi.spyOn(Layer.prototype, 'updateState').mockImplementation(() => undefined);
  vi.spyOn(Layer.prototype, 'getShaders').mockImplementation(shaders => shaders);
  const { WindParticleLayer } = await import('./wind-particle-layer');
  const gpu = device();
  const layer = new WindParticleLayer({ id: 'wind', prepared: null, gridBounds: [0, 0, 1, 1], spawnBounds: [0, 0, 1, 1], numParticles: 8, paused, centerLon: 0, zoom: 5 });
  (layer as unknown as { context: unknown }).context = { device: gpu.device, renderPass: {} };
  layer.initializeState();
  const update = (
    prepared: WindPreparedGrid,
    fieldKey = `f${prepared.serial}`,
    extra: Partial<{ zoom: number; moving: boolean; paused: boolean; occluded: boolean }> = {},
    extensionsChanged = false
  ) => {
    const oldProps = layer.props, props = { ...oldProps, prepared, fieldKey, visible: true, ...extra };
    (layer as unknown as { props: typeof props }).props = props;
    layer.updateState({ props, oldProps, changeFlags: { extensionsChanged }, context: {} } as never);
  };
  return { gpu, update, layer };
}

it('reuses particle buffers and the wind texture across same-size fields', async () => {
  const { gpu, update } = await layerWith();
  update(grid(1, 4, 10)); update(grid(2, 4, 20));
  expect(gpu.calls.textures).toBe(1);
  expect(gpu.calls.copies).toHaveLength(2);
  expect(gpu.calls.buffers).toBe(2);
  expect(gpu.calls.writes).toBe(2);
});

it('uploads a grid that reuses an evicted key with different bytes', async () => {
  const { gpu, update } = await layerWith();
  update(grid(1, 4, 10)); update(grid(2, 4, 240));
  expect(gpu.calls.copies.map(data => data[0])).toEqual([10, 240]);
});

it('recreates the texture when the grid size changes', async () => {
  const { gpu, update } = await layerWith();
  update(grid(1, 4, 10)); update(grid(2, 8, 10));
  expect(gpu.calls.textures).toBe(2);
});

it('prewarms the full profile once and regrows trails in the draw loop after a new field', async () => {
  const { update } = await layerWith(false);
  update(grid(1, 4, 10));
  expect(runs.count).toBe(24);
  expect((globalThis as { __avWindProfile?: unknown }).__avWindProfile).toEqual({ reduced: false, numParticles: 8, trailSteps: 27, prewarmSteps: 24 });
  update(grid(2, 4, 20));
  expect(runs.count).toBe(26);
});

it('prewarms the reduced profile again after each new field, since it never steps in draw', async () => {
  vi.stubGlobal('navigator', { webdriver: true });
  const { update } = await layerWith(false);
  update(grid(1, 4, 10));
  expect(runs.count).toBe(2);
  expect((globalThis as { __avWindProfile?: unknown }).__avWindProfile).toEqual({ reduced: true, numParticles: 8, trailSteps: 8, prewarmSteps: 2 });
  update(grid(2, 4, 20));
  expect(runs.count).toBe(4);
});

it('keeps particles for a new grid of the same field and restarts them for a new field', async () => {
  const { gpu, update } = await layerWith();
  update(grid(1, 4, 10), 'f1|surface');
  update(grid(2, 4, 20), 'f1|surface');
  expect(gpu.calls.copies).toHaveLength(2);
  expect(gpu.calls.writes).toBe(0);
  update(grid(3, 4, 30), 'f2|surface');
  expect(gpu.calls.writes).toBe(2);
});

it('prewarms paused trails, and again after a new field, so a still picture always shows', async () => {
  const { update } = await layerWith(true);
  update(grid(1, 4, 10));
  expect(runs.count).toBe(24);
  update(grid(2, 4, 20));
  expect(runs.count).toBe(48);
});

it('asks for a redraw only when the next simulation step is due', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { update, layer } = await layerWith(false);
  update(grid(1, 4, 10));
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});
  layer.draw(); layer.draw();
  vi.advanceTimersByTime(34);
  expect(redraw).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(redraw).toHaveBeenCalledTimes(1);
  const steps = runs.count;
  layer.draw();
  expect(runs.count).toBe(steps + 1);
  vi.advanceTimersByTime(35);
  expect(redraw).toHaveBeenCalledTimes(2);
});

it('cancels the pending redraw and frees both vertex arrays when its resources go', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { update, layer } = await layerWith(false);
  update(grid(1, 4, 10));
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});
  layer.draw();
  vi.spyOn(Layer.prototype, 'finalizeState').mockImplementation(() => undefined);
  layer.finalizeState({} as never);
  vi.advanceTimersByTime(100);
  expect(redraw).not.toHaveBeenCalled();
  // luma's Model.destroy leaves the vertex arrays of the draw model and the transform's model.
  expect(runs.vertexArrays).toBe(2);
});

it('defers live zoom-out reseed while moving and runs a short prewarm once the move settles', async () => {
  const { gpu, update } = await layerWith(false);
  const same = grid(1, 4, 10);
  update(same, 'f1|surface', { zoom: 5 });
  expect(runs.count).toBe(24);
  update(same, 'f1|surface', { zoom: 12 });
  update(same, 'f1|surface', { zoom: 10, moving: true });
  update(same, 'f1|surface', { zoom: 8, moving: true });
  expect(gpu.calls.writes).toBe(0);
  expect(runs.count).toBe(24);
  update(same, 'f1|surface', { zoom: 8, moving: false });
  expect(gpu.calls.writes).toBe(2);
  expect(runs.count).toBe(34);
});

it('does not ratchet paused zoom-in and prewarms paused zoom-out once when the move settles', async () => {
  const { gpu, update } = await layerWith(true);
  const same = grid(1, 4, 10);
  update(same, 'f1|surface', { zoom: 9 });
  expect(runs.count).toBe(24);
  update(same, 'f1|surface', { zoom: 12 });
  update(same, 'f1|surface', { zoom: 9 });
  expect(gpu.calls.writes).toBe(0);
  update(same, 'f1|surface', { zoom: 7, moving: true });
  expect(gpu.calls.writes).toBe(0);
  expect(runs.count).toBe(24);
  update(same, 'f1|surface', { zoom: 7, moving: false });
  expect(gpu.calls.writes).toBe(2);
  expect(runs.count).toBe(48);
});

it('reseeds once cumulative zoom-out crosses the threshold and ignores pan, zoom-in, and minor jitter', async () => {
  const { gpu, update } = await layerWith(false);
  const same = grid(1, 4, 10);
  update(same, 'f1|surface', { zoom: 5 });
  update(same, 'f1|surface', { zoom: 9 });
  update(same, 'f1|surface', { zoom: 9 });
  update(same, 'f1|surface', { zoom: 8.6 });
  expect(gpu.calls.writes).toBe(0);
  update(same, 'f1|surface', { zoom: 8.2 });
  expect(gpu.calls.writes).toBe(2);
  update(same, 'f1|surface', { zoom: 7.8 });
  expect(gpu.calls.writes).toBe(2);
});

it('preserves seededZoom across non-finite zoom and reseeds only once when fieldKey and zoom-out coincide', async () => {
  const { gpu, update } = await layerWith(false);
  const same = grid(1, 4, 10);
  update(same, 'f1|surface', { zoom: 9 });
  update(same, 'f1|surface', { zoom: Number.NaN });
  expect(gpu.calls.writes).toBe(0);
  update(grid(2, 4, 20), 'f1|surface', { zoom: 8 });
  expect(gpu.calls.writes).toBe(2);
  update(grid(3, 4, 30), 'f2|surface', { zoom: 6 });
  expect(gpu.calls.writes).toBe(4);
});

it('re-prewarms reduced trails on settled zoom-out and defers prewarm while hidden', async () => {
  vi.stubGlobal('navigator', { webdriver: true });
  const hidden = { hidden: false };
  vi.stubGlobal('document', hidden);
  const { gpu, update } = await layerWith(false);
  const same = grid(1, 4, 10);
  update(same, 'f1|surface', { zoom: 9 });
  expect(runs.count).toBe(2);
  hidden.hidden = true;
  update(same, 'f1|surface', { zoom: 7 });
  expect(gpu.calls.writes).toBe(2);
  expect(runs.count).toBe(2);
  hidden.hidden = false;
  update(same, 'f1|surface', { zoom: 7 });
  expect(runs.count).toBe(4);
});

it('prewarms if paused immediately after a live field reseed before draw steps run', async () => {
  const { update } = await layerWith(false);
  update(grid(1, 4, 10), 'f1|surface', { zoom: 9 });
  expect(runs.count).toBe(24);
  update(grid(2, 4, 20), 'f2|surface', { zoom: 9 });
  expect(runs.count).toBe(26);
  update(grid(2, 4, 20), 'f2|surface', { zoom: 9, paused: true });
  expect(runs.count).toBe(48);
});

it('switches both projected endpoints without uploading, reseeding or prewarming again', async () => {
  const { gpu, update, layer } = await layerWith();
  const prepared = grid(1, 4, 10);
  update(prepared);
  const shader = layer.getShaders().vs;
  expect(shader).toContain('DECKGL_FILTER_GL_POSITION(prevClip, geometry)');
  expect(shader).toContain('DECKGL_FILTER_GL_POSITION(currClip, geometry)');
  const steps = runs.count;
  update(prepared, 'f1', {}, true);
  update(prepared, 'f1', {}, true);
  expect(runs.vertexArrays).toBe(2);
  expect(runs.count).toBe(steps);
  expect(gpu.calls).toMatchObject({ textures: 1, buffers: 2, writes: 0 });
  expect(gpu.calls.copies).toHaveLength(1);
});

it('draws every contrast shadow pass before any white core pass and attenuates hybrid trails', async () => {
  const { update, layer } = await layerWith(true);
  update(grid(1, 4, 10), 'f1|surface');
  runs.draws = [];
  layer.draw();
  expect(runs.draws).toHaveLength(2);
  const trailPass0 = (runs.draws[0] as { windDraw: Record<string, number> }).windDraw;
  const trailPass1 = (runs.draws[1] as { windDraw: Record<string, number> }).windDraw;
  expect([trailPass0.passMode, trailPass1.passMode]).toEqual([0, 1]);
  expect(trailPass0.hybrid).toBe(0);

  (layer as unknown as { props: Record<string, unknown> }).props = { ...layer.props, hybrid: true, darkChrome: true };
  runs.draws = [];
  layer.draw();
  const hybridPass1 = (runs.draws[1] as { windDraw: Record<string, number> }).windDraw;
  expect(hybridPass1.hybrid).toBe(1);
  expect(hybridPass1.lineWidth).toBeLessThan(trailPass1.lineWidth!);
  expect(hybridPass1.opacity).toBeLessThan(trailPass1.opacity!);
});

it('cancels any pending stepTimer when paused flips true without tearing down GPU resources and resumes cleanly', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { gpu, update, layer } = await layerWith(false);
  const prepared = grid(1, 4, 10);
  update(prepared, 'f1|surface');
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});
  layer.draw();
  // Flip paused + occluded before the 35 ms step timer fires.
  update(prepared, 'f1|surface', { paused: true, occluded: true });
  vi.advanceTimersByTime(200);
  expect(redraw).not.toHaveBeenCalled();
  // Resources stay allocated for instantaneous resume.
  expect(runs.vertexArrays).toBe(0);
  expect(gpu.calls.buffers).toBe(2);
  // Drawing while paused/occluded does not step or reschedule.
  const stepsWhilePaused = runs.count;
  layer.draw();
  expect(runs.count).toBe(stepsWhilePaused);
  vi.advanceTimersByTime(200);
  expect(redraw).not.toHaveBeenCalled();

  // Resuming steps on draw and reschedules normally without recreating buffers.
  update(prepared, 'f1|surface', { paused: false, occluded: false });
  layer.draw();
  expect(runs.count).toBe(stepsWhilePaused + 1);
  expect(gpu.calls.buffers).toBe(2);
  vi.advanceTimersByTime(35);
  expect(redraw).toHaveBeenCalledTimes(1);
});

it('defers cold occluded startup prewarm until Snowglobe closes and respects pilot-paused preference on close', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { update, layer } = await layerWith(true);
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});

  // Cold ?3d=1 startup: occluded from the start runs zero GPU prewarm steps.
  update(grid(1, 4, 10), 'f1|surface', { paused: true, occluded: true });
  expect(runs.count).toBe(0);
  layer.draw();
  expect(runs.count).toBe(0);
  vi.advanceTimersByTime(100);
  expect(redraw).not.toHaveBeenCalled();

  // Scrubbing to a new field while still occluded keeps prewarm deferred.
  update(grid(2, 4, 20), 'f2|surface', { paused: true, occluded: true });
  expect(runs.count).toBe(0);

  // Closing Snowglobe with pilot-paused wind (e.g. reduced-motion) prewarms once for a still picture and schedules no loop.
  update(grid(2, 4, 20), 'f2|surface', { paused: true, occluded: false });
  expect(runs.count).toBe(24);
  layer.draw();
  expect(runs.count).toBe(24);
  vi.advanceTimersByTime(100);
  expect(redraw).not.toHaveBeenCalled();
});

it('resets lastStepMs when pausing with no pending stepTimer so resuming runs one step instead of catching up', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { update, layer } = await layerWith(false);
  const prepared = grid(1, 4, 10);
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});

  // Prewarm sets lastStepMs with no stepTimer scheduled yet.
  update(prepared, 'f1|surface');
  expect(runs.count).toBe(24);
  // Pause/occlude while stepTimer is undefined, wait a long time, then resume without an intervening paused draw.
  update(prepared, 'f1|surface', { paused: true, occluded: true });
  vi.advanceTimersByTime(500);
  update(prepared, 'f1|surface', { paused: false, occluded: false });
  layer.draw();
  expect(runs.count).toBe(25);
  vi.advanceTimersByTime(35);
  expect(redraw).toHaveBeenCalledTimes(1);
});

it('prewarms and starts live stepping when cold occluded startup closes into unpaused wind', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { update, layer } = await layerWith(true);
  const redraw = vi.spyOn(layer, 'setNeedsRedraw').mockImplementation(() => {});

  const prepared = grid(1, 4, 10);
  update(prepared, 'f1|surface', { paused: true, occluded: true });
  expect(runs.count).toBe(0);

  update(prepared, 'f1|surface', { paused: false, occluded: false });
  expect(runs.count).toBe(24);
  layer.draw();
  vi.advanceTimersByTime(34);
  expect(redraw).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(redraw).toHaveBeenCalledTimes(1);
});
