import { signal } from '@preact/signals';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { installGlide } from './glide';
import { glideMap } from './glide-map';

vi.mock('./glide-map', () => ({
  glideMap: vi.fn(() => ({
    launch: vi.fn(), clear: vi.fn(), inspect: vi.fn(), status: vi.fn(), ground: vi.fn()
  }))
}));

it('restores launch after interrupted drags and consumes map clicks without editing pins during Peek', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const root = document.createElement('div');
    const map = { on: vi.fn(), off: vi.fn(), getCanvas: () => root, project: () => ({ x: 0, y: 0 }) };
    root.innerHTML = '<div id="map-controls"></div>';
    const at = { name: 'Ridge', lat: 46, lon: 6 }, moved = { lat: 46.01, lon: 6 };
    const enabled = signal(true), peeking = signal(false), close = vi.fn();
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled, peeking, units: signal('metric'),
      build: signal(null), frame: signal(null), resolving: signal(false), groundTile: async () => null,
      source: vi.fn(), forecast: vi.fn(), close
    }, at);
    const drag = vi.mocked(glideMap).mock.calls[0]![1];
    glide.open(at);
    for (const event of ['touchcancel', 'blur', 'suspend']) {
      drag(moved, false);
      expect(root.textContent).toContain('46.0100°');
      if (event === 'suspend') { enabled.value = false; enabled.value = true; }
      else win.dispatchEvent(new win.Event(event));
      expect(root.textContent).toContain(at.name);
    }
    const overlay = vi.mocked(glideMap).mock.results[0]!.value;
    expect(overlay.status).toHaveBeenLastCalledWith(false, false);
    glide.pick(moved);
    expect(overlay.status).toHaveBeenLastCalledWith(false, true);
    glide.escape();
    expect(overlay.status).toHaveBeenLastCalledWith(false, false);
    peeking.value = true;
    expect(glide.pick(moved)).toBe(true);
    map.on.mock.calls.find(([event]) => event === 'contextmenu')![1]({ lngLat: { lat: 46.01, lng: 6 }, preventDefault: vi.fn() });
    peeking.value = false;
    glide.escape();
    expect(close).toHaveBeenCalledWith(at);
  } finally {
    controller.abort();
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
