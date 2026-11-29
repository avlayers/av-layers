import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function marker(search: string) {
  const marks: string[] = [];
  vi.stubGlobal('location', { search });
  const { traceMark } = await import('./trace');
  vi.stubGlobal('performance', { now: () => 0, mark: (name: string) => { marks.push(name); }, clearMarks: (name: string) => { for (let i = marks.length - 1; i >= 0; i--) if (marks[i] === name) marks.splice(i, 1); } });
  return { marks, mark: () => traceMark('av:requested', { frame: 'f', layer: 'l', buildId: 'b' }) };
}

it('bounds retained marks outside the bench', async () => {
  const { marks, mark } = await marker('?model=gfs');
  for (let i = 0; i < 1500; i++) mark();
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
