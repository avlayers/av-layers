import { describe, expect, it, vi } from 'vitest';
import { frame } from '@av/state';
import { cover, NOTHING } from '../src/parts/pane/cover.ts';
import { watchSize } from '../src/dom/measure.ts';
import { go, open, route3dStub } from './app.ts';

describe('relief listeners', () => {
  it('unsubscribes its cover and resize listeners when closed', async () => {
    let measure: (() => void) | undefined;
    const RealResizeObserver = globalThis.ResizeObserver;
    const realViewport = window.visualViewport;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          measure = cb;
        }
        observe(): void {}
        disconnect(): void {}
      }
    );
    vi.stubGlobal('visualViewport', undefined);
    const probe = document.createElement('div');
    let size = { w: frame.w, h: frame.h };
    Object.defineProperties(probe, {
      clientWidth: { get: () => size.w },
      clientHeight: { get: () => size.h }
    });
    watchSize(probe);
    vi.stubGlobal('ResizeObserver', RealResizeObserver);
    vi.stubGlobal('visualViewport', realViewport);

    await open('relief');
    cover(NOTHING);
    const padBefore = route3dStub.paddingUpdates;
    const resizesBefore = route3dStub.resizes;

    /* while mounted, cover and resize trigger padding / resize updates */
    cover({ ...NOTHING, below: 140 });
    expect(route3dStub.paddingUpdates).toBe(padBefore + 1);
    size = { w: 410, h: 860 };
    measure!();
    expect(route3dStub.resizes).toBe(resizesBefore + 1);

    /* after closing 3D, cover and resize no longer trigger updates */
    await go('relief');
    expect(route3dStub.disposed).toBe(true);
    const padClosed = route3dStub.paddingUpdates;
    const resizesClosed = route3dStub.resizes;
    cover({ ...NOTHING, below: 200 });
    cover(NOTHING);
    size = { w: 390, h: 844 };
    measure!();
    expect(route3dStub.paddingUpdates).toBe(padClosed);
    expect(route3dStub.resizes).toBe(resizesClosed);

    /* reopening does not duplicate listeners either */
    await go('relief');
    const padReopen = route3dStub.paddingUpdates;
    cover({ ...NOTHING, below: 140 });
    expect(route3dStub.paddingUpdates).toBe(padReopen + 1);
    await go('relief');
    cover(NOTHING);
  });
});
