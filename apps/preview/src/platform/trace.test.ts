import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.resetModules(); });

async function marker(search: string) {
  const marks: string[] = [];
  vi.stubGlobal('location', { search });
  const { traceMark } = await import('./trace');
  vi.stubGlobal('performance', { now: () => 0, mark: (name: string) => { marks.push(name); }, clearMarks: (name: string) => { for (let i = marks.length - 1; i >= 0; i--) if (marks[i] === name) marks.splice(i, 1); } });
  return { marks, mark: () => traceMark('av:requested', { frame: 'f', layer: 'l', buildId: 'b' }) };
}

it('bounds retained marks outside the bench', async () => {
  const { marks, mark } = await marker('?model=gfs');
  const { traceRoute } = await import('./trace');
  for (let i = 0; i < 1500; i++) { mark(); traceRoute('edit'); }
  expect(marks.length).toBeLessThanOrEqual(600);
  expect(marks.length).toBeGreaterThan(0);
});

it('keeps every mark under the bench observer', async () => {
  const { marks, mark } = await marker('?benchObserver=control');
  for (let i = 0; i < 1500; i++) mark();
  expect(marks).toHaveLength(1500);
});

it('presents an already shown selection again at once', async () => {
  const { marks } = await marker('?benchObserver=control');
  const { SelectionTrace } = await import('./trace');
  const trace = new SelectionTrace(), a = { build: { manifest: { buildId: 'b' } }, layer: 'l', frame: 'a' };
  trace.mark('av:uploaded', a); trace.idle();
  trace.shown(a);
  expect(marks.filter(name => name === 'av:presented')).toHaveLength(2);
});

it('presents a second upload of the same selection', async () => {
  const { marks } = await marker('?benchObserver=control');
  const { SelectionTrace } = await import('./trace');
  const trace = new SelectionTrace(), a = { build: { manifest: { buildId: 'b' } }, layer: 'l', frame: 'a' };
  trace.mark('av:uploaded', a); trace.idle();
  trace.mark('av:uploaded', a); trace.idle();
  expect(marks.filter(name => name === 'av:uploaded')).toHaveLength(1);
  expect(marks.filter(name => name === 'av:presented')).toHaveLength(2);
});

it.each(['lift', 'wind'])('keeps a delayed %s paint tied to its requested generation across a repeated frame', async layer => {
  const marks: Array<{ name: string; detail: { generation?: number; view?: string } }> = [], callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('performance', { mark: (name: string, { detail }: { detail: { generation?: number; view?: string } }) => marks.push({ name, detail }) });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.push(callback); return callbacks.length; });
  const { SelectionTrace, traceMark } = await import('./trace');
  const trace = new SelectionTrace(), selection = { build: { manifest: { buildId: 'b' } }, layer, frame: 'f' };
  traceMark('av:requested', { buildId: 'b', layer: 'lift', frame: 'f' });
  trace.mark('av:uploaded', selection, 'box');
  traceMark('av:requested', { buildId: 'b', layer: 'lift', frame: 'next' });
  traceMark('av:requested', { buildId: 'b', layer: 'lift', frame: 'f' });
  for (let callback = callbacks.shift(); callback; callback = callbacks.shift()) callback(0);
  if (layer === 'wind') {
    expect(marks.some(mark => mark.name === 'av:painted')).toBe(false);
    trace.painted(true);
  }
  const requested = marks.filter(mark => mark.name === 'av:requested'), paint = marks.find(mark => mark.name === 'av:painted')!;
  expect(paint.detail.generation).toBe(requested[0]!.detail.generation);
  expect(paint.detail.generation).not.toBe(requested[2]!.detail.generation);
  expect(paint.detail.view).toBe('box');
});

it('drops an unpresented upload when cleared before idle', async () => {
  const { marks } = await marker('?benchObserver=control');
  const { SelectionTrace } = await import('./trace');
  const trace = new SelectionTrace(), a = { build: { manifest: { buildId: 'b' } }, layer: 'l', frame: 'a' };
  trace.mark('av:uploaded', a);
  trace.clear();
  trace.idle();
  expect(marks.filter(name => name === 'av:presented')).toHaveLength(0);
});
