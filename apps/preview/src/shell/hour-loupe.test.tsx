// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { options, render, type VNode } from 'preact';
import { act } from 'preact/test-utils';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createStartup } from '../app/startup';
import { createPreviewStore } from '../stores/app-store';
import { STRIP_LINGER_MS } from './gesture-tokens';
import { HourLoupe } from './hour-loupe';

function trackRenders() {
  const counts = new Map<string, number>();
  const opts = options as unknown as { __r?: (vnode: VNode) => void };
  const prev = opts.__r;
  opts.__r = (vnode: VNode) => {
    if (typeof vnode.type === 'function' && vnode.type.name) {
      counts.set(vnode.type.name, (counts.get(vnode.type.name) ?? 0) + 1);
    }
    prev?.(vnode);
  };
  return {
    count: (name: string) => counts.get(name) ?? 0,
    reset: () => counts.clear(),
    restore: () => { opts.__r = prev; }
  };
}

let host: HTMLElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); });
afterEach(() => { render(null, host); host.remove(); vi.useRealTimers(); });

describe('HourLoupe', () => {
  it('does not re-render on selectedFrame, requestedTime, mapCenter, or point updates while inactive', () => {
    const tracker = trackRenders();
    try {
      const build = fixtureBuild();
      const store = createPreviewStore(createStartup('', null, false).initial);
      store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id! });
      store.writer.point({
        open: true,
        validMs: Date.parse(build.manifest.frames[0]!.validTime),
        card: { windFromDeg: 270, windMps: 5, gustMps: 8, launchGustKmh: null, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null }
      });

      act(() => render(<HourLoupe view={store.view} />, host));
      expect(host.querySelector('.hour-loupe')).toBeNull();
      expect(tracker.count('HourLoupe')).toBe(1);
      expect(tracker.count('HourLoupeBody')).toBe(0);

      tracker.reset();
      act(() => {
        store.writer.forecast({ selectedFrame: build.manifest.frames[1]!.id!, mapCenter: { lat: 46.1, lng: 6.2 } });
        store.writer.intent({ requestedTime: build.manifest.frames[1]!.validTime });
        store.writer.point({
          validMs: Date.parse(build.manifest.frames[1]!.validTime),
          card: { windFromDeg: 180, windMps: 7, gustMps: 11, launchGustKmh: null, liftMslM: 1700, liftAglM: 800, cloudBase: false, noLift: false, climbMps: 1.5, stars: null }
        });
      });

      expect(tracker.count('HourLoupe')).toBe(0);
      expect(tracker.count('HourLoupeBody')).toBe(0);
      expect(host.querySelector('.hour-loupe')).toBeNull();
    } finally {
      tracker.restore();
    }
  });

  it('mounts HourLoupeBody on clock scrub and unmounts after linger', () => {
    vi.useFakeTimers();
    const build = fixtureBuild();
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id! });
    store.writer.point({
      open: true,
      validMs: Date.parse(build.manifest.frames[0]!.validTime),
      card: { windFromDeg: 270, windMps: 5, gustMps: 8, launchGustKmh: null, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null }
    });

    const clock = document.createElement('div');
    clock.id = 'clock';
    const tape = document.createElement('div');
    tape.className = 'ck-tape';
    clock.append(tape);
    document.body.append(clock);

    try {
      act(() => render(<HourLoupe view={store.view} />, host));
      expect(host.querySelector('.hour-loupe')).toBeNull();

      act(() => {
        const down = new Event('pointerdown', { bubbles: true });
        Object.assign(down, { isPrimary: true, pointerId: 1 });
        tape.dispatchEvent(down);
      });
      expect(host.querySelector('.hour-loupe')?.getAttribute('data-at')).toBe('clock');

      act(() => {
        const up = new Event('pointerup', { bubbles: true });
        Object.assign(up, { isPrimary: true, pointerId: 1 });
        tape.dispatchEvent(up);
      });
      expect(host.querySelector('.hour-loupe')?.hasAttribute('data-closing')).toBe(true);

      act(() => { vi.advanceTimersByTime(STRIP_LINGER_MS + 10); });
      expect(host.querySelector('.hour-loupe')).toBeNull();
    } finally {
      clock.remove();
    }
  });
});
