// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mountLaunchDeck } from './launch-deck.ts';
import { windgramClock } from './windgram-time-axis.ts';
import { fixture, merged, point } from '~tests/windgram-harness.ts';

function createHosts() {
  const root = document.createElement('div');
  const windgram = document.createElement('div');
  const windgramKey = document.createElement('div');
  const meteogram = document.createElement('div');
  const meteogramKey = document.createElement('div');
  const sounding = document.createElement('div');
  const soundingHour = document.createElement('span');
  const soundingKey = document.createElement('div');
  root.append(windgram, windgramKey, meteogram, meteogramKey, sounding, soundingHour, soundingKey);
  return { root, windgram, windgramKey, meteogram, meteogramKey, sounding, soundingHour, soundingKey };
}

describe('mountLaunchDeck', () => {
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

    expect(hosts.windgram.querySelector('.sky-days')).not.toBeNull();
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
    expect([hosts.windgram, hosts.sounding].map(host => host.dataset.look)).toEqual(['dark', 'dark']);
    expect(hosts.meteogram.querySelector('svg')?.getAttribute('data-wg-theme')).toBe('navy');
    expect(hosts.windgram.querySelector('.values small')!.textContent).toBe('ft MSL');

    deck.dispose();
    expect([hosts.windgram, hosts.meteogram, hosts.sounding].map(host => host.childElementCount)).toEqual([0, 0, 0]);
  });

  it('counts heights from the switch the page owns and hands it a tap on the scale', async () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile }), onAboveChange = vi.fn();
    const options = { point, frameId: 'f015', unitSystem: 'metric', theme: 'paper', viewMode: '1d', totalFrames: frames.length, onFrame: vi.fn(), onAboveChange, launch: { name: 'Ridge', altitude: 1000, wind: 0b10 } } as const;
    const datum = () => [hosts.windgram, hosts.sounding].map(host => host.querySelector('.values small')!.textContent);
    const deck = mountLaunchDeck(hosts, { frames }, build, { ...options, above: true });
    expect(datum()).toEqual(['m AGL', 'm AGL']);
    deck.refresh({ frames }, { ...options, above: false });
    expect(datum()).toEqual(['m MSL', 'm MSL']);
    const scale = hosts.windgram.querySelector('[data-act="above"]')!;
    for (const type of ['pointerdown', 'pointerup']) scale.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
    expect(onAboveChange).toHaveBeenCalledWith(true);
    expect(datum()).toEqual(['m AGL', 'm AGL']);
    // A tow field keeps heights above the field on its flat scale, whatever the page's switch, and says so.
    deck.dispose();
    const groundAlong = (points: readonly unknown[]) => Promise.resolve(new Float32Array(points.length).fill(1000));
    const tow = mountLaunchDeck(hosts, { frames }, build, { ...options, above: false, launch: { name: 'Tow', altitude: 1000 }, groundAlong });
    await vi.waitFor(() => expect(datum()).toEqual(['m AGL', 'm AGL']));
    expect(hosts.windgram.querySelector('[data-act="above"]')).toBeNull();
    tow.dispose();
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
    const gaps = () => hosts.meteogram.querySelectorAll('[fill*="-mg-hatch"]:not(.wg-mg-unread)').length;
    expect(gaps()).toBe(2);
    const frames = merged(full);
    deck.refresh({ frames }, { point, frameId: 'f016', unitSystem: 'metric', theme: 'paper', viewMode: '1d', totalFrames: 5, onFrame: vi.fn() });
    expect(gaps()).toBe(0);
    /* the fixture's 16 -> 19 step reads rain of 18-19 alone */
    expect(hosts.meteogram.querySelectorAll('.wg-mg-unread').length).toBe(1);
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

  it('reads one height in both charts: a tap sets it, a mouse only shows it, a swipe leaves it', () => {
    const hosts = createHosts();
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile });
    const deck = mountLaunchDeck(hosts, { frames }, build, {
      point, frameId: 'f014', unitSystem: 'metric', theme: 'paper', viewMode: '1d',
      totalFrames: frames.length, onFrame: vi.fn(),
    });
    document.body.append(hosts.root);
    const drawing = hosts.sounding.querySelector('.wg-drawing')!, svg = drawing.querySelector('svg')!;
    const height = Number(svg.getAttribute('height')), width = Number(svg.getAttribute('width'));
    vi.spyOn(drawing, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, height));
    const heightIn = (host: Element) => host.querySelector('.values b')!.textContent, both = () => [heightIn(hosts.windgram), heightIn(hosts.sounding)];
    const rest = heightIn(hosts.sounding);
    const pointer = (type: string, y: number, pointerType: 'touch' | 'mouse', pointerId: number) =>
      drawing.dispatchEvent(new PointerEvent(type, { clientX: 120, clientY: y, pointerType, pointerId, isPrimary: true, bubbles: true }));
    const high = Math.round(height * 0.25), low = Math.round(height * 0.72);

    // happy-dom resolves no layered touch-action, so the swipe names its own.
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ touchAction: 'pan-y' } as CSSStyleDeclaration);
    pointer('pointerdown', high, 'touch', 7);
    pointer('pointermove', low, 'touch', 7);
    pointer('pointerup', low, 'touch', 7);
    expect(both()).toEqual([rest, rest]);

    pointer('pointermove', low, 'mouse', 1);
    expect(heightIn(hosts.sounding)).not.toBe(rest);
    expect(heightIn(hosts.windgram)).toBe(rest);
    pointer('pointerleave', low, 'mouse', 1);
    hosts.sounding.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    expect(both()).toEqual([rest, rest]);

    pointer('pointerdown', high, 'touch', 8);
    pointer('pointerup', high + 2, 'touch', 8);
    const set = heightIn(hosts.sounding);
    expect(set).not.toBe(rest);
    expect(both()).toEqual([set, set]);

    hosts.sounding.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(both()).toEqual([rest, rest]);
    deck.dispose();
    hosts.root.remove();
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
