import { describe, expect, it, vi } from 'vitest';
import { createHistoryController, readPreviewView, type PreviewViewState } from './history-controller';
import { previewUrl } from './url-state';

const state = { model: 'gfs' as const, reference: 'agl' as const, layer: null, opacity: 0.5, lat: 40, lon: -100, zoom: 5, units: 'metric' as const };

function harness() {
  const push = vi.fn(), replace = vi.fn();
  const history = createHistoryController({ pathname: () => '/', search: () => '', push, replace }, false);
  return { history, push, replace };
}

describe('history controller', () => {
  it('writes push and replace modes', () => {
    const test = harness();
    test.history.write(state, 'push');
    test.history.write({ ...state, zoom: 6 }, 'replace');
    expect(test.push).toHaveBeenCalledTimes(1);
    expect(test.replace).toHaveBeenCalledTimes(1);
  });

  it('suppresses writes while a restoration owns the generation', () => {
    const test = harness();
    const generation = test.history.beginRestore();
    test.history.write(state, 'push');
    expect(test.push).not.toHaveBeenCalled();
    test.history.endRestore(generation);
    test.history.write(state, 'push');
    expect(test.push).toHaveBeenCalledTimes(1);
  });

  it('ignores an older restoration completion', () => {
    const test = harness();
    const first = test.history.beginRestore(), second = test.history.beginRestore();
    test.history.endRestore(first);
    expect(test.history.restoring()).toBe(true);
    test.history.endRestore(second);
    expect(test.history.restoring()).toBe(false);
  });

  it('deduplicates the current URL', () => {
    const test = harness();
    const url = previewUrl('/', state), search = url.slice(url.indexOf('?'));
    const same = createHistoryController({ pathname: () => '/', search: () => search, push: test.push, replace: test.replace }, false);
    same.write(state, 'push');
    expect(test.push).not.toHaveBeenCalled();
  });

  it('compares the full Glide polar while keeping omitted and invalid settings separate from explicit defaults', () => {
    const glide = { kind: 'glide', from: { lat: 46, lon: 7 }, to: { lat: 46.1, lon: 7.1 } } as const;
    const settings = { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 };
    const url = previewUrl('/', state);
    const push = vi.fn();
    const history = createHistoryController({
      pathname: () => '/', search: () => url.slice(1), state: () => ({ avView: { ...glide, settings } }), push, replace: vi.fn()
    }, false);
    history.write(state, 'push', { ...glide, mode: 'Forecast', settings: { ...settings } });
    expect(push).not.toHaveBeenCalled();
    history.write(state, 'push', glide);
    history.write(state, 'push', { ...glide, settings: { ...settings, minArrival: 20 } });
    expect(push).toHaveBeenCalledTimes(2);
    expect(readPreviewView({ avView: { ...glide, settings: { ...settings, speedKmh: NaN } } })).toEqual(glide);
  });

  it('pushes structured view transitions even when the URL is unchanged and deduplicates identical views', () => {
    const url = previewUrl('/', state), search = url.slice(url.indexOf('?'));
    let currentState: unknown = { avView: { kind: 'map' } };
    const push = vi.fn((_u: string, data?: unknown) => { currentState = data; });
    const replace = vi.fn((_u: string, data?: unknown) => { currentState = data; });
    const history = createHistoryController({ pathname: () => '/', search: () => search, state: () => currentState, push, replace }, false);

    const card: PreviewViewState = { kind: 'point', at: { lat: 45.8, lon: 6.2 }, mode: 'card' };
    const windgram: PreviewViewState = { kind: 'point', at: { lat: 45.8, lon: 6.2 }, mode: 'expanded' };
    const full: PreviewViewState = { kind: 'point', at: { lat: 45.8, lon: 6.2 }, mode: 'expanded', full: true };

    history.write(state, 'push', card);
    history.write(state, 'push', card); // deduplicated
    history.write(state, 'push', windgram);
    history.write(state, 'push', full);
    expect(push).toHaveBeenCalledTimes(3);
    expect(history.readView()).toEqual({ ...full, pushed: { card: true, expanded: true, full: true } });
    expect(readPreviewView({ avView: { kind: 'glide', from: { lat: 46, lon: 7, name: 'Ridge' }, to: { lat: 46.1, lon: 7.1 } } }))
      .toEqual({ kind: 'glide', from: { lat: 46, lon: 7, name: 'Ridge' }, to: { lat: 46.1, lon: 7.1 } });
    expect(readPreviewView({ avView: { kind: 'packs' } })).toEqual({ kind: 'packs' });
    expect(readPreviewView(null)).toBeNull();
  });
});

/** A browser history: `go` moves on the next `deliver()`, which fires the popstate as the browser would. */
function browser(start: unknown = { avView: { kind: 'point', at: { lat: 45.8, lon: 6.2 }, mode: 'card' } }) {
  const entries: { url: string; state: unknown }[] = [{ url: '/?a=1', state: start }];
  let index = 0;
  const pending: number[] = [];
  const kinds: string[] = [];
  const at = () => entries[index]!;
  const host = {
    pathname: () => '/', search: () => at().url.slice(1), state: () => at().state,
    push: vi.fn((url: string, state?: unknown) => { entries.splice(index + 1); entries.push({ url, state: state ?? null }); index++; }),
    replace: vi.fn((url: string, state?: unknown) => { entries[index] = { url, state: state ?? null }; }),
    go: vi.fn((delta: number) => { pending.push(delta); })
  };
  const history = createHistoryController(host, false);
  const deliver = (handle: (kind: string) => void = () => {}) => {
    while (pending.length) {
      const delta = pending.shift()!;
      index = Math.max(0, Math.min(entries.length - 1, index + delta));
      history.popped(kind => { kinds.push(kind); handle(kind); });
    }
  };
  return { history, host, entries, deliver, kinds, index: () => index, at };
}

describe('layer entry', () => {
  it('does not claim a rejected push or lose a held layer on a rejected replace', () => {
    const { history, host } = browser();
    const blocked = () => { throw new Error('rate limited'); };
    host.push.mockImplementationOnce(blocked).mockImplementationOnce(blocked);
    history.holdLayer();
    history.releaseLayer();
    expect(host.go).not.toHaveBeenCalled();
    expect(history.write(state, 'push')).toBe(false);
    history.holdLayer();
    host.replace.mockImplementationOnce(blocked);
    expect(history.write(state, 'push')).toBe(false);
    history.releaseLayer();
    expect(host.go).toHaveBeenCalledExactlyOnceWith(-1);
  });

  const field = { ...state, layer: 'star-rating' as const };

  it('turns a layer into a plain entry without waiting when the browser refuses to pop it', () => {
    const { history, host, at } = browser();
    history.holdLayer();
    host.go.mockImplementationOnce(() => { throw new DOMException('limited', 'SecurityError'); });
    history.releaseLayer();
    expect(at().state).toMatchObject({ avLayer: false, avView: { kind: 'point' } });
    expect(history.write(field, 'replace')).toBe(true);
    history.releaseLayer();
    expect(host.go).toHaveBeenCalledOnce();
  });

  it('keeps a local fallback with a queued traversal', () => {
    const { history, host, deliver } = browser();
    history.holdLayer();
    history.releaseLayer();
    const fallback = vi.fn();
    host.go.mockImplementationOnce(() => { throw new DOMException('limited', 'SecurityError'); });
    history.traverse(-1, fallback);
    expect(fallback).not.toHaveBeenCalled();
    deliver();
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('holds one entry for any number of layers; system Back leaves it as a layer pop', () => {
    const test = browser();
    test.history.holdLayer();
    test.history.holdLayer();
    expect(test.entries).toHaveLength(2);
    expect(test.at().state).toMatchObject({ avLayer: true, avView: { kind: 'point' } });
    test.host.go(-1);
    test.deliver();
    expect(test.kinds).toEqual(['layer']);
    test.history.releaseLayer();
    expect(test.host.go).toHaveBeenCalledTimes(1);
  });

  it('pops its entry on an in-app close and writes what changed in the layer onto the entry below', () => {
    const test = browser();
    test.history.holdLayer();
    test.history.write(field, 'replace');
    expect(test.at().state).toEqual({ avLayer: true });
    test.history.releaseLayer();
    expect(test.history.write(field, 'replace')).toBe(false); // waits for the pop
    expect(test.host.replace).toHaveBeenCalledTimes(1);
    test.deliver(kind => { if (kind === 'swallow') test.history.write(field, 'replace'); });
    expect(test.kinds).toEqual(['swallow']);
    expect(test.index()).toBe(0);
    expect(test.at().url).toBe(previewUrl('/', field));
    expect(test.entries).toHaveLength(2); // the popped entry is forward history, overwritten by the next push
  });

  it('turns a push from inside a layer into its entry, so Back returns to the view below', () => {
    const test = browser();
    test.history.holdLayer();
    const windgram: PreviewViewState = { kind: 'point', at: { lat: 45.8, lon: 6.2 }, mode: 'expanded' };
    expect(test.history.write(state, 'push', windgram)).toBe(true);
    expect(test.entries).toHaveLength(2);
    expect(test.at().state).toEqual({ avView: { ...windgram, pushed: { card: false, expanded: true, full: false } } });
    test.history.releaseLayer();
    expect(test.host.go).not.toHaveBeenCalled();
  });

  it('keeps a card opened during a layer pop local when the browser refuses the queued write', () => {
    const test = browser({ avView: { kind: 'map' } });
    test.history.holdLayer();
    test.history.releaseLayer();
    const blocked = () => { throw new Error('rate limited'); };
    test.host.push.mockImplementationOnce(blocked);
    test.host.replace.mockImplementationOnce(blocked);
    const committed = vi.fn();
    const card: PreviewViewState = { kind: 'point', at: { lat: 46, lon: 7 }, mode: 'card' };
    expect(test.history.write(state, 'push', card, committed)).toBe(false);
    test.deliver();
    expect(test.history.readView()).toEqual({ kind: 'map' });
    expect(committed).not.toHaveBeenCalled();
  });

  it('runs holds, writes and traversals that arrive during a pop after it, in order', () => {
    const test = browser();
    test.history.holdLayer();
    test.history.releaseLayer();
    const card: PreviewViewState = { kind: 'point', at: { lat: 46, lon: 7 }, mode: 'card' };
    test.history.holdLayer();
    expect(test.history.write(state, 'push', card)).toBe(false);
    test.history.traverse(-1);
    expect(test.host.go).toHaveBeenCalledTimes(1);
    test.deliver();
    // The re-held entry, then the push taking it over, then the step back.
    expect(test.entries).toHaveLength(2);
    expect(test.entries[1]!.state).toEqual({ avView: card });
    expect(test.host.go).toHaveBeenLastCalledWith(-1);
  });

  it('goes ahead after a second when the popstate never comes', () => {
    vi.useFakeTimers();
    try {
      const test = browser();
      test.history.holdLayer();
      test.history.releaseLayer();
      test.history.write(field, 'replace');
      expect(test.host.replace).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(test.host.replace).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('steps an in-app Back over a held entry', () => {
    const test = browser();
    test.history.holdLayer();
    test.history.traverse(-1);
    expect(test.host.go).toHaveBeenLastCalledWith(-2);
    test.deliver();
    expect(test.kinds).toEqual(['view']);
  });

  it('steps back over a held entry it lands on with nothing open, and drops the mark on a cold load', () => {
    const test = browser();
    test.history.holdLayer();
    test.history.releaseLayer();
    test.deliver();
    test.host.go(1); // Forward
    test.deliver();
    expect(test.kinds).toEqual(['swallow', 'stale', 'swallow']);
    expect(test.index()).toBe(0);

    const view = { avView: { kind: 'map' }, avLayer: true };
    const replace = vi.fn();
    createHistoryController({ pathname: () => '/', search: () => '?a=1', state: () => view, push: vi.fn(), replace }, false);
    expect(replace).toHaveBeenCalledWith('/?a=1', { avView: { kind: 'map' }, avLayer: false });
  });
});
