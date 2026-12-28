// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mountLaunchDeck } from './launch-deck.ts';
import { windgramClock } from './windgram-time-axis.ts';
import { fixture, level, merged, point, set } from '~tests/windgram-harness.ts';

function createHosts() {
  const root = document.createElement('div');
  const windgram = document.createElement('div');
  const windgramTools = document.createElement('div');
  const windgramKey = document.createElement('div');
  const meteogram = document.createElement('div');
  const meteogramKey = document.createElement('div');
  const sounding = document.createElement('div');
  const soundingHour = document.createElement('span');
  const soundingReadout = document.createElement('p');
  const soundingKey = document.createElement('div');
  root.append(windgram, windgramTools, windgramKey, meteogram, meteogramKey, sounding, soundingHour, soundingReadout, soundingKey);
  return { root, windgram, windgramTools, windgramKey, meteogram, meteogramKey, sounding, soundingHour, soundingReadout, soundingKey };
}

describe('mountLaunchDeck', () => {
  it('changes only the Windgram height on a stitched launch page', () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 20, 38, 39, 62, 68]);
    const frames = merged({ sample, profile });
    set(frames[3], { 'thermal-top-msl': 7300 });
    frames[3].profile.levels.push(level(300, 9000, -36, -45, 8, 5));
    const onFrame = vi.fn(), onViewModeChange = vi.fn(), onRequestFullHorizon = vi.fn();
    const deck = mountLaunchDeck(hosts, { frames }, build, {
      point, frameId: 'f039', unitSystem: 'metric', theme: 'paper', viewMode: '3d', onFrame, onViewModeChange, onRequestFullHorizon,
    });
    const toggle = hosts.windgramTools.querySelector('button')!;
    const sounding = hosts.sounding.firstElementChild, meteogram = hosts.meteogram.firstElementChild;
    expect(toggle.hidden).toBe(false);
    expect(hosts.windgram.querySelector('[data-cloud-overflow]')).not.toBeNull();
    toggle.click();
    expect(toggle.ariaPressed).toBe('true');
    expect(hosts.windgram.querySelector('[data-cloud-overflow]')).toBeNull();
    expect(hosts.windgram.querySelectorAll('[data-windgram-day]')).toHaveLength(3);
    expect(hosts.sounding.firstElementChild).toBe(sounding);
    expect(hosts.meteogram.firstElementChild).toBe(meteogram);
    toggle.click();
    expect(hosts.windgram.querySelector('[data-cloud-overflow]')).not.toBeNull();
    expect(onFrame).not.toHaveBeenCalled();
    expect(onViewModeChange).not.toHaveBeenCalled();
    expect(onRequestFullHorizon).not.toHaveBeenCalled();
    deck.dispose();
    expect(hosts.windgramTools.firstElementChild).toBeNull();
  });

  it('mounts Windgram, Meteogram and Skew-T Sounding together and steps hours in lockstep', () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile });
    const onFrame = vi.fn();
    const onVisibleDaysChange = vi.fn();
    const onSoundingAvailable = vi.fn();

    const deck = mountLaunchDeck(hosts, { frames }, build, {
      point, frameId: 'f014', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      totalFrames: frames.length, onFrame, onVisibleDaysChange, onSoundingAvailable,
    });

    expect(hosts.windgram.querySelector('svg.windgram')).not.toBeNull();
    expect(hosts.meteogram.querySelector('svg')).not.toBeNull();
    expect(hosts.sounding.querySelector('svg')).not.toBeNull();
    expect(hosts.windgramKey.innerHTML).not.toBe('');
    expect(hosts.meteogramKey.innerHTML).not.toBe('');
    expect(hosts.soundingKey.innerHTML).not.toBe('');
    expect(hosts.soundingHour.textContent).not.toBe('');
    expect(onSoundingAvailable).toHaveBeenCalledWith(true);
    expect(onVisibleDaysChange).toHaveBeenCalledWith([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);

    deck.stepHour(1);
    expect(onFrame).toHaveBeenCalledWith('f015');

    deck.refresh({ frames }, {
      point, frameId: 'f015', unitSystem: 'imperial', theme: 'navy', viewMode: '1d',
      totalFrames: frames.length, onFrame, onVisibleDaysChange, onSoundingAvailable,
    });
    expect(hosts.windgram.querySelector('svg.windgram')?.getAttribute('data-wg-theme')).toBe('navy');
    expect(hosts.meteogram.querySelector('svg')?.getAttribute('data-wg-theme')).toBe('navy');
    expect(hosts.sounding.querySelector('svg')?.getAttribute('data-wg-theme')).toBe('navy');

    deck.dispose();
  });

  it('requests full horizon in 1d mode when the active day only holds partial map frames', async () => {
    const hosts = createHosts();
    const full = fixture([10, 11, 12, 16, 19]);
    const partialFrames = merged({ sample: full.sample, profile: full.profile }).slice(0, 3);
    const onRequestFullHorizon = vi.fn();

    const deck = mountLaunchDeck(hosts, { frames: partialFrames }, full.build, {
      point, frameId: 'f011', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      totalFrames: 5, loading: false, onFrame: vi.fn(), onRequestFullHorizon,
    });

    await Promise.resolve();
    expect(onRequestFullHorizon).toHaveBeenCalled();
    const gaps = () => hosts.meteogram.querySelectorAll('[fill*="-mg-hatch"]').length;
    expect(gaps()).toBe(2);
    const frames = merged(full);
    deck.refresh({ frames }, { point, frameId: 'f016', unitSystem: 'metric', theme: 'paper', viewMode: '1d', totalFrames: 5, onFrame: vi.fn() });
    expect(gaps()).toBe(0);
    deck.dispose();
  });

  it('requests the missing local hour before selecting it and steps through both 01:00s at fall back', async () => {
    const hosts = createHosts(), fix = fixture([14, 18, 22, 38, 42, 46, 53, 54, 63, 65, 67, 69, 71]);
    const frames = merged(fix), partial = frames.filter(f => f.id !== 'f067');
    const events: string[] = [];
    const options = {
      point, timeZone: 'America/New_York', frameId: 'f018', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      onFrame: (id: string) => events.push(id), onRequestFullHorizon: () => events.push('request')
    } as const;
    const deck = mountLaunchDeck(hosts, { frames: partial }, fix.build, options);
    deck.selectDay('2026-11-01');
    expect(events).toEqual(['request', 'f067']);
    deck.refresh({ frames: partial }, { ...options, frameId: 'f067', loading: true });
    deck.stepHour(-1);
    deck.stepHour(1);
    expect(events.splice(0)).toEqual(['request', 'f067', 'f065', 'f069']);
    deck.refresh({ frames }, { ...options, frameId: 'f053' });
    const chart = hosts.meteogram.firstElementChild, bubbled = vi.fn();
    hosts.root.addEventListener('keydown', bubbled);
    const press = (key: string) => hosts.meteogram.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('Home');
    press('ArrowRight');
    press('End');
    press('ArrowLeft');
    expect(events.splice(0)).toEqual(['f054', 'f071', 'f046']);
    expect(bubbled).not.toHaveBeenCalled();
    deck.refresh({ frames }, { ...options, frameId: 'f054' });
    expect(hosts.meteogram.firstElementChild).toBe(chart);
    press('ArrowLeft');
    deck.stepHour(1);
    deck.refresh({ frames }, { ...options, frameId: 'f071' });
    press('ArrowRight');
    deck.dispose();
    deck.selectDay('2026-10-30');
    deck.stepHour(-1);
    press('Home');
    await Promise.resolve();
    expect(events).toEqual(['f053', 'f063']);
  });

  it('updates the Sounding reading on touch tap only, leaving vertical swipes steady and mouse hover unchanged', () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile });
    const deck = mountLaunchDeck(hosts, { frames }, build, {
      point, frameId: 'f014', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      totalFrames: frames.length, onFrame: vi.fn(),
    });
    const svg = hosts.sounding.firstElementChild as SVGSVGElement;
    const height = svg.viewBox.baseVal.height;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, svg.viewBox.baseVal.width, height));
    const cursor = () => hosts.sounding.querySelector('[data-sounding-cursor]')?.getAttribute('transform');
    const restText = hosts.soundingReadout.textContent;
    const restTransform = cursor();
    const ptr = (type: string, y: number, pointerType: 'touch' | 'mouse', pointerId = 1) =>
      hosts.sounding.dispatchEvent(new PointerEvent(type, { clientX: 120, clientY: y, pointerType, pointerId, isPrimary: true, bubbles: true }));

    // A vertical touch swipe neither flickers on down/move nor changes the reading on up/cancel.
    const topY = Math.round(height * 0.25), lowY = Math.round(height * 0.72);
    ptr('pointerdown', topY, 'touch', 7);
    expect(hosts.soundingReadout.textContent).toBe(restText);
    expect(cursor()).toBe(restTransform);
    ptr('pointermove', lowY, 'touch', 7);
    expect(hosts.soundingReadout.textContent).toBe(restText);
    expect(cursor()).toBe(restTransform);
    ptr('pointerup', lowY, 'touch', 7);
    expect(hosts.soundingReadout.textContent).toBe(restText);
    expect(cursor()).toBe(restTransform);

    // A touch tap updates the Sounding reading on pointerup.
    ptr('pointerdown', topY, 'touch', 8);
    expect(hosts.soundingReadout.textContent).toBe(restText);
    ptr('pointerup', topY + 2, 'touch', 8);
    expect(hosts.soundingReadout.textContent).not.toBe(restText);
    expect(cursor()).toBe(`translate(0 ${topY + 2})`);

    // Mouse hover still tracks pointermove and resets on pointerleave.
    ptr('pointermove', lowY, 'mouse', 1);
    expect(cursor()).toBe(`translate(0 ${lowY})`);
    ptr('pointerleave', lowY, 'mouse', 1);
    expect(hosts.soundingReadout.textContent).toBe(restText);
    expect(cursor()).toBe(restTransform);

    deck.dispose();
  });

  it('ignores touch pointermove on Meteogram while keeping mouse hover and tap selection', () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile });
    const onFrame = vi.fn();
    const deck = mountLaunchDeck(hosts, { frames }, build, {
      point, frameId: 'f014', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      totalFrames: frames.length, onFrame,
    });
    const svg = hosts.meteogram.firstElementChild as SVGSVGElement;
    const width = svg.viewBox.baseVal.width;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, svg.viewBox.baseVal.height));
    const pill = () => hosts.meteogram.querySelector('.wg-mg-pill-label')?.textContent;
    const restPill = pill();
    expect(restPill).toBeTruthy();

    const otherX = Math.round(width * 0.85);
    hosts.meteogram.dispatchEvent(new PointerEvent('pointermove', { clientX: otherX, clientY: 40, pointerType: 'touch', pointerId: 9, isPrimary: true, bubbles: true }));
    expect(pill()).toBe(restPill);

    hosts.meteogram.dispatchEvent(new PointerEvent('pointermove', { clientX: otherX, clientY: 40, pointerType: 'mouse', pointerId: 1, isPrimary: true, bubbles: true }));
    expect(pill()).not.toBe(restPill);
    hosts.meteogram.dispatchEvent(new PointerEvent('pointerleave', { clientX: otherX, clientY: 40, pointerType: 'mouse', pointerId: 1, isPrimary: true, bubbles: true }));
    expect(pill()).toBe(restPill);

    hosts.meteogram.dispatchEvent(new MouseEvent('click', { clientX: otherX, clientY: 40, bubbles: true }));
    expect(onFrame).toHaveBeenCalledWith('f016');

    deck.dispose();
  });

  it('caps the sounding clock formatter cache at 64 time zones', () => {
    const zones = Intl.supportedValuesOf('timeZone').slice(0, 65);
    expect(zones).toHaveLength(65);
    const validAt = '2026-07-14T14:00:00.000Z';
    const RealDTF = Intl.DateTimeFormat;
    let allocated = 0;
    const dtfSpy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, locales, options) {
      if (options && Object.keys(options).length === 2 && options.weekday === 'short' && options.timeZone) allocated++;
      return new RealDTF(locales, options);
    } as typeof Intl.DateTimeFormat);
    const callDelta = (timeZone: string) => {
      const before = allocated;
      expect(windgramClock(timeZone).weekdayTime(validAt)).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
      return allocated - before;
    };
    try {
      callDelta(zones[0]!);
      expect(callDelta(zones[0]!)).toBe(0);
      // 64 additional distinct zones cross the 64-entry cap and evict zones[0].
      for (const tz of zones.slice(1)) callDelta(tz);
      expect(callDelta(zones[0]!)).toBe(1);
      expect(callDelta(zones[0]!)).toBe(0);
    } finally {
      dtfSpy.mockRestore();
    }
  });
});
