// @vitest-environment happy-dom
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { roughArrival } from '@av/contracts/route-limits';
import { routeSampleValues } from '@av/client';
import { arrivalCoverage, clockText, type RouteProfile } from './route-profile';

const routeSectionPromise = import('@av/windgram/route-section');

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const sampleProfile = (): RouteProfile => {
  const ground = Float32Array.of(900, 900);
  return {
    points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }],
    cumulative: [0, 9000],
    startMs: 0,
    speedMps: 10,
    buildId: 'b',
    legSpeedMps: [10],
    legs: [],
    samples: [],
    values: [],
    groundAt: [0, 9000],
    ground,
    groundLow: ground,
    groundMid: ground,
    turnpointGround: [900, 900]
  };
};

const stubResizeObserver = () => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private resize: () => void) {}
    observe(node: HTMLElement) {
      Object.defineProperties(node, {
        clientWidth: { configurable: true, value: 420 },
        clientHeight: { configurable: true, value: 250 }
      });
      this.resize();
    }
    disconnect() {}
  });
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (Object.hasOwn(document, 'visibilityState')) {
    delete (document as unknown as Record<string, unknown>).visibilityState;
  }
  window.dispatchEvent(new Event('online'));
});

it('leads an arrival on a later local day with its weekday and rounds to the nearest minute', () => {
  // 1 Jan 1970 was a Thursday; Auckland is 12 h ahead of UTC then.
  const start = 3 * 3_600_000, next = start + 22 * 3_600_000;
  expect([clockText(start + 3_600_000, 'UTC', start), clockText(next, 'UTC', start), clockText(next, 'Pacific/Auckland', start), clockText(Infinity, 'UTC', start)])
    .toEqual(['04:00', 'Fri 01:00', 'Fri 13:00', '—']);
  // Nearest-minute rounding matches Glide's duration (e.g. 2.7 km at 36 km/h = 4m30s -> +5 min).
  expect(clockText(start + 270_000, 'UTC', start)).toBe('03:05');
  expect(clockText(start + 269_000, 'UTC', start)).toBe('03:04');
});

it('clears the cached sectionModule promise when loadSection fails so a retry recovers cleanly', async () => {
  vi.resetModules();
  const styleImport = await import('../../platform/import-with-styles');
  const orig = styleImport.importWithStyles;
  let failOnce = true;
  vi.spyOn(styleImport, 'importWithStyles').mockImplementation(async (importer, scope, shared) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('stylesheet');
    }
    return orig(importer, scope, shared);
  });
  const { loadSection } = await import('./route-profile');
  await expect(loadSection()).rejects.toThrow('stylesheet');
  const loaded = await loadSection();
  expect(typeof loaded.mountRouteSection).toBe('function');
});

describe('RouteProfileChart section load retry and cleanup', () => {
  const setupChart = async (spyImpl: (calls: number) => Promise<unknown>) => {
    vi.useFakeTimers();
    vi.resetModules();
    stubResizeObserver();
    const styleImport = await import('../../platform/import-with-styles');
    let calls = 0;
    const spy = vi.spyOn(styleImport, 'importWithStyles').mockImplementation((() => {
      calls++;
      return spyImpl(calls);
    }) as typeof styleImport.importWithStyles);
    const { online } = await import('../../platform/network');
    let onlineSubs = 0;
    const origSubscribe = online.subscribe.bind(online);
    vi.spyOn(online, 'subscribe').mockImplementation((fn: (value: boolean) => void) => {
      onlineSubs++;
      const unsub = origSubscribe(fn);
      let active = true;
      return () => {
        if (active) {
          active = false;
          onlineSubs--;
        }
        unsub();
      };
    });
    const visibilityListeners = new Set<EventListenerOrEventListenerObject>();
    const origAdd = document.addEventListener.bind(document);
    const origRemove = document.removeEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'visibilitychange' && listener) visibilityListeners.add(listener);
      origAdd(type, listener, options);
    });
    vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'visibilitychange' && listener) visibilityListeners.delete(listener);
      origRemove(type, listener, options);
    });
    const handles = () => ({
      timers: vi.getTimerCount(),
      online: onlineSubs,
      visibility: visibilityListeners.size
    });
    const { RouteProfileChart } = await import('./route-profile');
    const host = document.createElement('div');
    document.body.append(host);
    const unmount = () => {
      render(null, host);
      host.remove();
    };
    const mount = () => {
      render(h(RouteProfileChart, {
        profile: sampleProfile(),
        units: 'metric',
        timeZone: 'UTC',
        theme: 'paper',
        airspace: false,
        loading: false,
        onScrub: () => {}
      }), host);
    };
    return { host, mount, unmount, spy, online, handles };
  };

  it('recovers on offline -> online transition and releases all retry handles', async () => {
    const section = await routeSectionPromise;
    const { host, mount, unmount, spy, online, handles } = await setupChart(call =>
      call === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(section)
    );
    window.dispatchEvent(new Event('offline'));
    expect(online.peek()).toBe(false);
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(host.querySelector('.route-section-host > svg')).toBeNull();
      expect(handles()).toEqual({ timers: 1, online: 1, visibility: 1 });

      await act(async () => {
        window.dispatchEvent(new Event('online'));
        await flush();
      });
      await flush();
      expect(online.peek()).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(host.querySelector('.route-section-host > svg')).not.toBeNull();
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });
    } finally {
      unmount();
    }
  });

  it.each([true, false])('rechecks connectivity when shown and releases retry handles (missed online event: %s)', async missed => {
    const section = await routeSectionPromise;
    const { host, mount, unmount, spy, handles } = await setupChart(call =>
      call === 1 ? Promise.reject(new Error('transient')) : Promise.resolve(section)
    );
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(host.querySelector('.route-section-host > svg')).toBeNull();
      expect(handles()).toEqual({ timers: 1, online: 1, visibility: 1 });

      if (missed) window.dispatchEvent(new Event('offline'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();
      });
      await flush();
      expect(spy).toHaveBeenCalledTimes(2);
      expect(host.querySelector('.route-section-host > svg')).not.toBeNull();
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });
    } finally {
      unmount();
    }
  });

  it('retries after 30 s when staying online and releases all retry handles', async () => {
    const section = await routeSectionPromise;
    const { host, mount, unmount, spy, handles } = await setupChart(call =>
      call === 1 ? Promise.reject(new Error('timeout')) : Promise.resolve(section)
    );
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(handles()).toEqual({ timers: 1, online: 1, visibility: 1 });
      await act(async () => {
        vi.advanceTimersByTime(29_999);
        await flush();
      });
      expect(spy).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(1);
        await flush();
      });
      await flush();
      expect(spy).toHaveBeenCalledTimes(2);
      expect(host.querySelector('.route-section-host > svg')).not.toBeNull();
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });
    } finally {
      unmount();
    }
  });

  it('retries immediately without arming listeners when connectivity returns mid-flight', async () => {
    const section = await routeSectionPromise;
    let rejectFirst!: (err: Error) => void;
    const { host, mount, unmount, spy, online, handles } = await setupChart(call =>
      call === 1
        ? new Promise((_, reject) => { rejectFirst = reject; })
        : Promise.resolve(section)
    );
    window.dispatchEvent(new Event('offline'));
    expect(online.peek()).toBe(false);
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });

      await act(async () => {
        window.dispatchEvent(new Event('online'));
        rejectFirst(new Error('aborted offline'));
        await flush();
      });
      await flush();
      expect(online.peek()).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(host.querySelector('.route-section-host > svg')).not.toBeNull();
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });
    } finally {
      unmount();
    }
  });

  it('cancels armed retry timer, online subscription, and visibilitychange listener on unmount', async () => {
    const section = await routeSectionPromise;
    const { mount, unmount, spy, online, handles } = await setupChart(call =>
      call === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(section)
    );
    window.dispatchEvent(new Event('offline'));
    expect(online.peek()).toBe(false);
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(handles()).toEqual({ timers: 1, online: 1, visibility: 1 });

      await act(() => { unmount(); });
      await flush();
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(60_000);
        await flush();
      });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it('does not arm retry handles when loadSection rejects after unmount', async () => {
    const section = await routeSectionPromise;
    let rejectFirst!: (err: Error) => void;
    const { mount, unmount, spy, online, handles } = await setupChart(call =>
      call === 1
        ? new Promise((_, reject) => { rejectFirst = reject; })
        : Promise.resolve(section)
    );
    window.dispatchEvent(new Event('offline'));
    expect(online.peek()).toBe(false);
    try {
      await act(() => { mount(); });
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });

      await act(() => { unmount(); });
      await act(async () => {
        rejectFirst(new Error('late failure'));
        await flush();
      });
      expect(handles()).toEqual({ timers: 0, online: 0, visibility: 0 });

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(60_000);
        await flush();
      });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });
});

it('passes each column its hazard word for the cursor', async () => {
  vi.resetModules();
  stubResizeObserver();
  const section = await routeSectionPromise;
  const mount = vi.spyOn(section, 'mountRouteSection');
  const styleImport = await import('../../platform/import-with-styles');
  vi.spyOn(styleImport, 'importWithStyles').mockResolvedValue(section as never);
  const { RouteProfileChart } = await import('./route-profile');
  const blank = routeSampleValues({ layers: {} });
  const profile: RouteProfile = {
    ...sampleProfile(),
    samples: [0, 4500, 9000].map((atM, i) => ({ atM, lat: 0, lon: atM / 90_000, leg: 0, etaMs: i * 60_000, frame: 'f0' })),
    values: [{ ...blank, hazard: 'storm' }, { ...blank, hazard: 'hazard-data-missing' }, { ...blank, hazard: null }]
  };
  const host = document.createElement('div');
  document.body.append(host);
  try {
    await act(() => { render(h(RouteProfileChart, { profile, units: 'metric', timeZone: 'UTC', theme: 'paper', airspace: false, loading: false, onScrub: () => {} }), host); });
    await act(flush);
    expect(mount.mock.calls.at(-1)![1].columns.map(column => column.hazardLabel)).toEqual(['Storm', 'Missing data', undefined]);
  } finally { render(null, host); host.remove(); }
});

it('marks rough arrivals up to half a 60 km route and withholds past half', () => {
  const check = (unforecastM: number) => {
    const cov = arrivalCoverage({ ...sampleProfile(), cumulative: [0, 60_000], unforecastM }, false, 60_000);
    return { unknownEnd: cov.unknownEnd, rough: !cov.unknownEnd && roughArrival(cov.unforecast, 60_000) };
  };
  expect(check(2900)).toEqual({ unknownEnd: false, rough: false });
  expect(check(3100)).toEqual({ unknownEnd: false, rough: true });
  expect(check(30_000)).toEqual({ unknownEnd: false, rough: true });
  expect(check(30_100)).toEqual({ unknownEnd: true, rough: false });
});
