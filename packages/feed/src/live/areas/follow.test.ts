import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKS_KEY, POLICY_KEY } from '@av/versions';
import { hostOf, idle, NOW, session } from '../../../test/areas.ts';
import { KEEP_TEXT } from './follow.ts';
import { createLiveAreas } from './index.ts';

const ELFER = { name: 'Elfer', lat: 47.15, lon: 11.35 };
const NATTERS = { name: 'Natters', lat: 47.23, lon: 11.34 };

function start({ tracked = true } = {}) {
  const fake = session();
  const host = hostOf();
  if (tracked) host.settings.set(PACKS_KEY, '1');
  let now = NOW;
  const areas = createLiveAreas({
    api: 'https://api.test',
    airspaceTag: '',
    host: host.host,
    foreground: () => false,
    isOnline: () => !host.link.offline,
    onChange: () => {},
    shown: Promise.resolve(),
    now: () => now,
    packs: fake.packs
  });
  const later = async (ms: number): Promise<void> => {
    now += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { ...fake, ...host, areas, later };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('the areas of stars and new runs', () => {
  it('updates an open route as its last saved day ends within the same minute', async () => {
    const { areas, change, later } = start({ tracked: false });
    const route = idle.packs[1]!;
    const routeDays = { held: 1, total: 3, throughMs: NOW + 500 };
    change({ ...idle, packs: [{ ...route, builds: [{ ...route.builds[0]!, routeDays }] }] });
    const days = () => areas.read().list[0]!.routeDays?.held;
    expect(days()).toBe(1);
    await later(500);
    expect(days()).toBe(0);
    areas.dispose();
  });
  it('checks 4 s after the first forecast on a device that keeps areas', async () => {
    const { calls, later } = start();
    await later(3999);
    expect(calls.sync).not.toHaveBeenCalled();
    await later(1);
    expect(calls.sync).toHaveBeenCalledTimes(1);
  });
  it('checks nothing on a device with no areas, no stars and no kept route', async () => {
    const { calls, later } = start({ tracked: false });
    await later(10_000);
    expect(calls.sync).not.toHaveBeenCalled();
  });
  it('leaves a running pass alone: the timer check waits for its end', async () => {
    const { calls, later, star } = start();
    let done = (): void => {};
    calls.sync.mockImplementation(
      () =>
        new Promise<void>(end => {
          done = end;
        })
    );
    star({ launches: [ELFER] });
    await later(4000);
    expect(calls.sync).toHaveBeenCalledTimes(1);
    done();
    await later(4000);
    expect(calls.sync).toHaveBeenCalledTimes(2);
  });
  it('names a star on cellular under Wi-Fi only, and offline, without a download', () => {
    const { calls, star, link } = start();
    link.wifi = false;
    star({ launches: [ELFER] });
    link.offline = true;
    star({ launches: [NATTERS, ELFER] });
    expect([calls.retitle.mock.calls.length, calls.sync.mock.calls.length]).toEqual([2, 0]);
  });
  it.each([
    ['a star', { launches: [ELFER] }],
    ['a kept route', { route: [ELFER, NATTERS] }]
  ] as const)(
    'lists the area of %s from before it ran, without a download on cellular under Wi-Fi only',
    (_, places) => {
      const fake = session();
      const host = hostOf();
      host.link.wifi = false;
      host.star(places);
      const areas = createLiveAreas({
        api: 'https://api.test',
        airspaceTag: '',
        host: host.host,
        foreground: () => false,
        isOnline: () => true,
        onChange: () => {},
        shown: Promise.resolve(),
        packs: fake.packs
      });
      expect([fake.calls.retitle.mock.calls.length, fake.calls.sync.mock.calls.length]).toEqual([1, 0]);
      areas.dispose();
    }
  );
  it('downloads the area of a new star where the policy allows it', () => {
    const { calls, star, host } = start();
    star({ launches: [ELFER] });
    expect(calls.sync).toHaveBeenCalledWith(host.saved());
  });
  it('renames the area of a renamed star, and does nothing when the stars that have areas stay', () => {
    const { calls, star } = start();
    star({ launches: [ELFER] });
    star({ launches: [{ ...ELFER, name: 'Elferspitze' }] });
    star({ launches: [{ ...ELFER, name: 'Elferspitze' }] });
    expect([calls.sync.mock.calls.length, calls.retitle.mock.calls.length]).toEqual([1, 1]);
  });
  it('applies local policy changes immediately and preserves explicit downloads', async () => {
    const { calls, areas, link, change, later, host } = start();
    link.wifi = false;
    await later(4000);
    areas.read().choose('any');
    expect(calls.sync).toHaveBeenCalledWith(host.saved());
    change({ ...idle, busy: true });
    areas.read().choose('manual');
    expect(calls.cancel.mock.calls).toEqual([[true]]);
    // A quick reversal while the cancellation is still settling needs a fresh pass.
    areas.read().choose('any');
    expect(calls.sync).toHaveBeenCalledTimes(1);
    change(idle);
    await later(4000);
    expect(calls.sync).toHaveBeenCalledTimes(2);
    areas.dispose();
  });
  it.each(['full', 'network', null] as const)(
    'rechecks storage after Wi-Fi returned during a transfer (%s)',
    async failed => {
      const { calls, change, later, on, link, areas } = start();
      link.wifi = false;
      await later(5000);
      expect(calls.sync).not.toHaveBeenCalled();
      change({ ...idle, busy: true });
      link.wifi = true;
      on().link();
      await later(2000);
      change({ ...idle, failed });
      await later(2000);
      expect(calls.sync).toHaveBeenCalledTimes(failed === 'full' ? 0 : 1);
      areas.dispose();
    }
  );
  it('uses the last stored policy if the local write fails', () => {
    const { calls, areas, host, link } = start();
    link.wifi = false;
    vi.spyOn(host.settings, 'write').mockImplementation(() => {});
    areas.read().choose('any');
    expect(areas.read().policy).toBe('wifi');
    expect(calls.sync).not.toHaveBeenCalled();
    expect(calls.cancel).not.toHaveBeenCalled();
    areas.dispose();
  });
  it('stops downloads it started when the policy or the link stops allowing them, and picks up when it allows them again', () => {
    const { calls, on, settings, link, areas } = start();
    expect(areas.read().policy).toBe('wifi');
    settings.set(POLICY_KEY, 'manual');
    on().link();
    expect(calls.cancel).toHaveBeenCalledWith(true);
    expect(areas.read().policy).toBe('manual');
    settings.set(POLICY_KEY, 'any');
    link.wifi = false;
    on().link();
    expect(calls.sync).toHaveBeenCalledTimes(1);
  });
  it('looks for new runs back at the front after 30 min, and only picks up what stopped before then', async () => {
    const { calls, on, later, change } = start();
    await later(4000);
    calls.sync.mockClear();
    change({ ...idle, packs: idle.packs.slice(0, 3) });
    on().front();
    expect(calls.sync).not.toHaveBeenCalled();
    await later(30 * 60_000 + 1);
    on().front();
    expect(calls.sync).toHaveBeenCalledTimes(1);
  });
  it('warns once in an iOS tab when the first area appears after a star', () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone Safari/605', maxTouchPoints: 5 });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    try {
      const { star, change, host } = start({ tracked: false });
      change({ ...idle, packs: [] });
      star({ launches: [ELFER] });
      change(idle);
      change(idle);
      expect(vi.mocked(host.tell).mock.calls).toEqual([[KEEP_TEXT]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the kept route', () => {
  const ROUTE = [ELFER, NATTERS];
  it('downloads at once on the switch, also under Manual, and follows it without another pass', async () => {
    const { areas, calls, star, settings, on, later } = start();
    settings.set(POLICY_KEY, 'manual');
    star({ route: ROUTE }, false);
    areas.read().routeKept();
    const saved = calls.sync.mock.calls.at(-1);
    on().saved();
    await later(4000);
    expect([saved?.[1], saved?.[2], calls.sync.mock.calls.length, calls.retitle.mock.calls.length]).toEqual([
      true,
      'route',
      1,
      0
    ]);
  });
  it.each([
    ['dropped', null, false],
    ['kept offline', ROUTE, true]
  ] as const)('only reconciles a route %s', (_, route, offline) => {
    const { areas, calls, star, link } = start({ tracked: false });
    link.offline = offline;
    star({ route }, false);
    areas.read().routeKept();
    expect([calls.sync.mock.calls.length, calls.retitle.mock.calls.length]).toEqual([0, 1]);
  });
  it.each([
    ['only reconciles', 'manual', [0, 1]],
    ['syncs as a star would', 'any', [1, 0]]
  ] as const)('after an edit %s under %s, without the switch download', (_, policy, counts) => {
    const { areas, calls, star, settings } = start();
    settings.set(POLICY_KEY, policy);
    star({ route: ROUTE }, false);
    areas.read().routeKept(true);
    expect([calls.sync.mock.calls.length, calls.retitle.mock.calls.length]).toEqual(counts);
    expect(calls.sync.mock.calls.flat()).not.toContain(true);
  });
});
