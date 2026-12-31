import { describe, expect, it, vi } from 'vitest';
import { frame } from '../src/core/size.ts';
import { cover, NOTHING } from '../src/parts/pane/cover.ts';
import { reliefView } from '../src/relief/host.tsx';
import { go, open } from './app.ts';
import { watchSize } from '../src/dom/measure.ts';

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
    const redraw = vi.spyOn(reliefView()!, 'redraw');

    /* while mounted, cover and resize trigger redraw */
    cover({ ...NOTHING, below: 140 });
    expect(redraw).toHaveBeenCalledTimes(1);
    size = { w: 410, h: 860 };
    measure!();
    expect(redraw).toHaveBeenCalledTimes(2);

    /* after closing 3D, cover and resize no longer trigger redraw */
    await go('relief');
    redraw.mockClear();
    cover({ ...NOTHING, below: 200 });
    cover(NOTHING);
    size = { w: 390, h: 844 };
    measure!();
    expect(redraw).not.toHaveBeenCalled();

    /* reopening does not duplicate listeners either */
    await go('relief');
    redraw.mockClear();
    cover({ ...NOTHING, below: 140 });
    expect(redraw).toHaveBeenCalledTimes(1);
    await go('relief');
    cover(NOTHING);
  });
});
