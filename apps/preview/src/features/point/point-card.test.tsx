import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { Window } from 'happy-dom';
import { assessHour, type PointCardStars, type PointCardValues, type StarFactor } from '@av/client';
import { STAR_FLAG_STORM, STAR_FLAG_WET } from '@av/soaring';
import { starHour } from '~tests/hour-fixture';
import { online } from '../../platform/network';
import { createDismissStack } from '../../app/dismiss-stack';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { PlaceName, PointCard, roseLabel, SaveStar, Verdict } from './point-card';
import { AirspaceBox, DayStrip, gustWindowLabel, hazardCue } from './point-widgets';
import { PointPanel } from './point-panel';
import { hazardItems } from './hazard-items';
import { windSwatch } from './tier-colours';

it('keeps an offline miss empty until the pilot opens the nearby profile, with Back to the pin', async () => {
  const win = new Window(), wasOnline = online.peek(), host = win.document.createElement('div') as unknown as HTMLElement;
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'av.packs' ? '1' : null });
  const connection = online as { value: boolean };
  connection.value = false;
  const pin = { lat: 45, lon: 7 }, nearby = { lat: 45.01, lon: 7 };
  const nearestHeld = vi.fn(async () => ({ point: nearby, name: 'Ridge', metres: 1112 }));
  vi.doMock('../packs/pack-panel', () => ({ nearestHeld }));
  const store = createPreviewStore(createStartup('', null).initial), openSite = vi.fn();
  const commands = { pointElsewhere: () => null, openSite, togglePacks: vi.fn() };
  try {
    store.writer.forecast({ build: { manifest: { model: 'gfs', buildId: 'run', frames: [] } } as never, selectedFrame: 'f001' });
    store.writer.point({ open: true, at: pin, failed: true });
    render(<PointCard store={store} commands={commands as never} />, host);
    await vi.waitFor(() => expect(host.textContent).toContain('Ridge'));
    expect(nearestHeld).toHaveBeenCalledWith(pin, 'gfs', 'run', 'f001', expect.any(Number));
    expect(openSite).not.toHaveBeenCalled();
    expect(host.querySelector('.point-summary-lines')).toBeNull();
    host.querySelector<HTMLButtonElement>('.point-summary-failed button')!.click();
    expect(openSite).toHaveBeenCalledWith({ ...nearby, name: 'Ridge' });
    const close = () => {
      store.writer.point({ open: false, at: null });
      render(<PointCard store={store} commands={commands as never} />, host);
    };
    close();
    store.writer.point({ open: true, at: nearby, failed: false });
    render(<PointCard store={store} commands={commands as never} />, host);
    host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click();
    expect(openSite).toHaveBeenLastCalledWith({ ...pin, name: '' });
    store.writer.point({ at: pin, failed: true });
    render(<PointCard store={store} commands={commands as never} />, host);
    await vi.waitFor(() => expect(host.textContent).toContain('Ridge'));
    host.querySelector<HTMLButtonElement>('.point-summary-failed button')!.click();
    store.writer.point({ at: nearby, failed: false });
    render(<PointCard store={store} commands={commands as never} />, host);
    expect(host.querySelector('[aria-label="Back"]')).not.toBeNull();
    close();
    store.writer.point({ open: true, at: nearby });
    render(<PointCard store={store} commands={commands as never} />, host);
    expect(host.querySelector('[aria-label="Back"]')).toBeNull();
  } finally {
    render(null, host);
    connection.value = wasOnline;
    vi.doUnmock('../packs/pack-panel');
    await win.happyDOM.close();
  }
});

const values = { windFromDeg: 270, windMps: 5, gustMps: 9 } as PointCardValues;

it('stacks equipment badges separately from the limit count and exposes each zone', () => {
  const equipment = [{ code: 'TMZ', tag: 'TMZ East G SFC–FL95' }, { code: 'RMZ', tag: 'RMZ West G SFC–FL55' }] as const;
  const box = renderToString(<AirspaceBox theme="stone" onOpen={null}
    airspace={{ equipment, kind: 'ctl', cls: 'D', tags: ['CTR'], inside: true, bottom: 'SFC', top: '2500' }} />);
  expect(box).toContain('<span>TMZ</span><span>RMZ</span>');
  expect(box).not.toContain('point-airspace-more');
  for (const { tag } of equipment) expect(box).toContain(tag);
});

it('says the ground wind and the launch sectors, and when the sectors come from terrain', () => {
  const sectors = 2 | 1 << 2 | 2 << 14;
  expect(roseLabel(values, 'metric')).toBe('Wind from the west, 18 km/h, gusts 33');
  expect(roseLabel(values, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 33. Tailwind. Good wind N, NW · possible NE');
  expect(roseLabel(values, 'metric', sectors, true)).toBe('Wind from the west, 18 km/h, gusts 33. Good wind N, NW · possible NE (from terrain)');
  expect(roseLabel(null, 'metric', 2)).toBe('Ground wind unavailable. Good wind N');
  expect(roseLabel({ ...values, gustWindowH: 1 }, 'metric')).toBe('Wind from the west, 18 km/h, gusts 33 (1h max)');
  expect(roseLabel({ ...values, gustWindowH: 3 }, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 33 (3h max). Tailwind. Good wind N, NW · possible NE');
  expect(roseLabel({ ...values, gustWindowH: 0 }, 'metric')).toBe('Wind from the west, 18 km/h, gusts 33 (instant)');
  expect(roseLabel({ ...values, gustWindowH: null }, 'metric')).toBe('Wind from the west, 18 km/h, gusts 33');
  expect(gustWindowLabel(0)).toBe('instant');
  expect(gustWindowLabel(1)).toBe('1h max');
  expect(gustWindowLabel(3)).toBe('3h max');
  expect(gustWindowLabel(1.5)).toBe('1.5h max');
  expect(gustWindowLabel(null)).toBeNull();
  expect(gustWindowLabel(undefined)).toBeNull();
  expect(gustWindowLabel(-1)).toBeNull();
  expect(gustWindowLabel(Number.NaN)).toBeNull();
  expect(gustWindowLabel(Number.POSITIVE_INFINITY)).toBeNull();
});

/** An hour's assessment from its star status, reason and storm level, as the card reads it. */
const assessed = (factor: StarFactor | null, storm: number | null = null, status: 'valid' | 'hazard' | 'unavailable' = 'hazard', flags = 0, stars = 3.5) =>
  assessHour(starHour(status === 'valid' ? stars : status, factor, flags, storm === null ? {} : { 'storm-level': storm }), null);
type Over = { status?: 'valid' | 'hazard' | 'unavailable'; stars?: number | null; factor?: StarFactor | null; flags?: number; storm?: number | null; text?: string };
const stars = ({ status = 'valid', stars = 3.5, factor = 'climb', flags = 0, storm = null, text = '3.5★ (limited by climb)' }: Over): PointCardStars =>
  ({ ...assessed(factor, storm, status, flags, stars ?? 0), text });
const verdict = (over: Over) => renderToString(<Verdict stars={stars(over)} />);

it('shows the rating as the legend writes it, what limits it only in its title and label', () => {
  expect(verdict({})).toBe('<span class="point-stars" role="img" aria-label="3.5★ (limited by climb)" title="3.5★ (limited by climb)">3½★</span>');
  expect(verdict({ stars: 0.5, factor: 'height' })).toContain('½★');
  expect(verdict({ stars: 0, factor: 'no-thermals' })).toBe('');
  expect(verdict({ status: 'unavailable', stars: null })).toBe('');
});

it('flags a wet rated hour and keeps a hazard\'s own glyph, its words only in the label', () => {
  // The audit's wet 3½★ hour: the rain flag shows beside the stars.
  const wet = verdict({ flags: STAR_FLAG_WET });
  expect(wet).toContain('3½★');
  expect(wet).toContain('aria-label="Precip"');
  expect(wet).not.toContain('data-hazard');
  expect(verdict({ flags: STAR_FLAG_STORM })).toContain('aria-label="Storm nearby"');
  const hazard = verdict({ status: 'hazard', stars: null, factor: 'wind-aloft', flags: STAR_FLAG_WET });
  expect(hazard).not.toContain('★');
  expect(hazard).toContain('data-hazard');
  expect(hazard).toContain('aria-label="Wind aloft · Precip"');
  expect(verdict({ status: 'hazard', stars: null, factor: null })).toContain('aria-label="Hazard"');
});

it('renders SaveStar with pressed state and clear labels', () => {
  const unsaved = renderToString(<SaveStar saved={false} onToggle={() => {}} />);
  expect(unsaved).toContain('aria-pressed="false"');
  expect(unsaved).toContain('aria-label="Save place"');
  const saved = renderToString(<SaveStar saved={true} onToggle={() => {}} />);
  expect(saved).toContain('aria-pressed="true"');
  expect(saved).toContain('aria-label="Remove saved place"');
  expect(saved).toContain('#ffc83d');
});

it('edits a saved place name in place: Enter and blur commit, Escape cancels', async () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const DomEvent = win.Event as unknown as typeof Event;
  const DomKeyEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  const prevDoc = globalThis.document;
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  globalThis.document = doc;
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const onRename = vi.fn();
  try {
    render(<PlaceName name="45.812°, 6.251°" open={true} onRename={onRename} />, host);
    const button = host.querySelector<HTMLButtonElement>('button.point-place-edit')!;
    expect(button.textContent).toBe('45.812°, 6.251°');
    button.click();
    await flush();
    let input = host.querySelector<HTMLInputElement>('input.point-place-input')!;
    expect(input.value).toBe('45.812°, 6.251°');
    input.value = 'North Ridge';
    input.dispatchEvent(new DomEvent('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new DomKeyEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith('North Ridge');

    // Escape cancels without calling onRename.
    onRename.mockClear();
    host.querySelector<HTMLButtonElement>('button.point-place-edit')!.click();
    await flush();
    input = host.querySelector<HTMLInputElement>('input.point-place-input')!;
    input.value = 'Ignored';
    input.dispatchEvent(new DomEvent('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new DomKeyEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(onRename).not.toHaveBeenCalled();
    expect(host.querySelector('input.point-place-input')).toBeNull();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});


it('shows the verdict line\'s words as a hint on a tap anywhere along it', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial), hint = vi.fn();
  const show = (over: Over | null) => {
    store.writer.point({ open: true, card: { ...values, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: over && stars(over) } });
    render(<PointCard store={store} commands={{ hint, pointElsewhere: () => null } as never} />, host);
    const line = host.querySelector<HTMLElement>('.point-verdict')!;
    line.click();
    return [...line.querySelectorAll<HTMLElement>('[title]')].map(item => item.title);
  };
  try {
    // The hour's text already carries the flags: the hint says each once.
    expect(show({ flags: STAR_FLAG_WET, text: '3.5★ (limited by climb) · precip' })).toEqual(['3.5★ (limited by climb) · precip', 'Precip']);
    expect(hint).toHaveBeenLastCalledWith('3.5★ (limited by climb) · precip');
    expect(show({ status: 'hazard', stars: null, factor: 'wind-aloft', flags: STAR_FLAG_STORM, text: 'Hazard: strong wind aloft · storm nearby' })).toEqual(['Wind aloft · Storm nearby']);
    expect(hint).toHaveBeenLastCalledWith('Hazard: strong wind aloft · storm nearby');
    // A 0★ hour draws nothing, yet a tap says why it is zero, before any flag.
    expect(show({ stars: 0, factor: 'no-thermals', text: '0★ (no thermals)' })).toEqual([]);
    expect(hint).toHaveBeenLastCalledWith('0★ (no thermals)');
    expect(show({ stars: 0, factor: 'night', text: '0★ (night) · precip', flags: STAR_FLAG_WET })).toEqual(['Precip']);
    expect(hint).toHaveBeenLastCalledWith('0★ (night) · precip');
    hint.mockClear();
    // An empty line has nothing to say.
    show(null);
    expect(hint).not.toHaveBeenCalled();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

const lines = (html: string) => html.match(/class="point-line[ "]/g)!.length;

it('shows only positive Ridge climb alongside the thermal reading and leaves warnings in place', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div'), store = createPreviewStore(createStartup('', null).initial);
  document.body.appendChild(host);
  const show = (mps: number | null) => {
    store.writer.ridgeMps(mps);
    render(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />, host);
    return host.querySelector<HTMLDetailsElement>('.point-ridge');
  };
  try {
    store.writer.intent({ units: 'metric' });
    store.writer.point({ open: true, card: { ...values, climbMps: 1.2, sheared: true, stars: stars({ flags: STAR_FLAG_STORM }) } });
    const ridge = show(0.6)!, trigger = ridge.querySelector('summary')!;
    expect(ridge.open).toBe(false);
    expect(trigger.getAttribute('aria-label')).toBe('Ridge +0.6 m/s');
    expect(ridge.parentElement?.querySelector('.tier-pill')?.textContent).toBe('1.2 m/s');
    expect(ridge.parentElement?.querySelector('.point-sheared svg')).toBeTruthy();
    expect(host.querySelector('.point-verdict')?.textContent).toContain('3½★');
    expect(host.querySelector('[aria-label="Storm nearby"]')).not.toBeNull();
    expect(lines(host.innerHTML)).toBe(3);
    ridge.dispatchEvent(new win.PointerEvent('pointerenter', { pointerType: 'mouse' }) as unknown as Event);
    expect(ridge.open).toBe(true);
    ridge.dispatchEvent(new win.PointerEvent('pointerleave', { pointerType: 'mouse' }) as unknown as Event);
    expect(ridge.open).toBe(false);
    trigger.focus();
    expect(ridge.open).toBe(true);
    trigger.blur();
    expect(ridge.open).toBe(false);
    trigger.click();
    expect(ridge.open).toBe(true);
    expect(show(0.0495)?.querySelector('.pop-body')?.textContent).toBe('Ridge +0.05 m/s');
    store.writer.intent({ units: 'imperial' });
    store.writer.point({ card: { ...values, noLift: true, climbMps: null, stars: stars({ factor: 'no-thermals', stars: 0 }) } });
    expect(show(0.6)?.querySelector('.pop-body')?.textContent).toBe('Ridge +120 ft/min');
    expect(host.querySelector('.point-stars')).toBeNull();
    for (const mps of [null, 0, -0.5]) expect(show(mps)).toBeNull();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('heads a named launch with catalogue MSL and keeps three lines, the clearance signed and the dry top in the cloud\'s title', () => {
  const store = createPreviewStore(createStartup('', null).initial);
  store.writer.point({ open: true, location: 'Planfait', elevationM: 867, site: { lat: 45.85, lon: 6.22, altitude: 960 },
    card: { ...values, liftMslM: 983, liftAglM: 116, dryTopMslM: 1210, dryTopAglM: 343, cloudBase: true, noLift: false, stars: null, climbMps: 1 } });
  const card = () => renderToString(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />);
  const states: string[] = [card()];
  const withLinks = renderToString(<PointCard store={store} commands={{
    pointElsewhere: () => ({
      Windy: { url: 'https://w.test/?a,b', target: '800 hPa · 12Z' },
      Meteoblue: { url: 'https://m.test/', target: '10 m' },
      'Google Maps': { url: 'https://g.test/' }
    })
  } as never} />);
  expect(withLinks).toContain('href="https://w.test/?a,b" title="800 hPa · 12Z" target="_blank" rel="noopener" data-dismiss');
  expect(withLinks).toContain('href="https://m.test/" title="10 m" target="_blank" rel="noopener" data-dismiss');
  expect(withLinks).toContain('href="https://g.test/" target="_blank" rel="noopener" data-dismiss');
  expect(withLinks).toContain('>Windy</a>');
  expect(withLinks).toContain('>Meteoblue</a>');
  expect(withLinks).toContain('>Google Maps</a>');
  expect(card()).toContain('960 m');
  expect(card()).toContain('>23 m <span class="point-ref">↑ Launch</span>');
  expect(card()).toContain('title="Cloud base, dry top 250 m above launch"');
  expect(card()).not.toContain('116 m');
  store.writer.point({ card: { ...store.view.point.value.card!, liftMslM: 940, dryTopMslM: 930 } });
  states.push(card());
  expect(card()).toContain('<span data-below-launch>−20 m <span class="point-ref">↓ Launch</span></span>');
  expect(card()).toContain('dry top 30 m below launch');
  // MSL: the ceiling keeps its red, and its height over the launch is its title.
  store.writer.intent({ reference: 'msl' });
  states.push(card());
  expect(card()).toContain('<span data-below-launch title="20 m below launch">940 m <span class="point-ref">↓ MSL</span><span class="sr-only">, 20 m below launch</span></span>');
  expect(card()).toContain('dry top 930 m MSL');
  store.writer.point({ card: { ...store.view.point.value.card!, liftMslM: 983 } });
  expect(card()).toContain('<span title="23 m above launch">983 m');
  store.writer.intent({ reference: 'agl' });
  store.writer.point({ site: undefined, card: { ...store.view.point.value.card!, dryTopMslM: undefined, dryTopAglM: 343 } });
  states.push(card());
  expect(card()).toContain('title="Cloud base, dry top 343 m AGL"');
  store.writer.point({ card: { ...store.view.point.value.card!, cloudBase: false, noLift: true } });
  states.push(card());
  expect(card()).toContain('aria-label="Top of lift (TOL)"');
  expect(card()).toContain('<span title="No usable lift">0<span class="sr-only">, no usable lift</span></span>');
  store.writer.point({ card: null });
  states.push(card());
  expect(states.map(lines)).toEqual([3, 3, 3, 3, 3, 3]);
});

it('waits with – for a launch altitude still being read, then shows the height over the launch or over the grid', () => {
  const store = createPreviewStore(createStartup('', null).initial), site = { lat: 45.85, lon: 6.22 };
  store.writer.point({ open: true, location: 'Planfait', elevationM: 867, site: { ...site, altitudePending: true },
    card: { ...values, liftMslM: 983, liftAglM: 116, cloudBase: false, noLift: false, stars: null, climbMps: 1 } });
  const figure = () => renderToString(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />).match(/class="ceiling-button"[^>]*><span>(.*?)<\/span><\/span>/)![1];
  expect(figure()).toBe('– <span class="point-ref">Launch');
  store.writer.point({ site: { ...site, altitude: 960 } });
  expect(figure()).toBe('23 m <span class="point-ref">↑ Launch');
  // No altitude after the read settled (catalogue gap, failed or offline load): the grid's figure.
  store.writer.point({ site });
  expect(figure()).toBe('116 m <span class="point-ref">AGL');
  // While it waits the cloud's title names no dry top: the grid's AGL one would sit beside the –.
  store.writer.point({ site: { ...site, altitudePending: true }, card: { ...store.view.point.value.card!, cloudBase: true, dryTopMslM: 1210, dryTopAglM: 343 } });
  expect(renderToString(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />)).toContain('title="Cloud base"');
  store.writer.point({ site });
  expect(renderToString(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />)).toContain('title="Cloud base, dry top 343 m AGL"');
  store.writer.point({ card: { ...store.view.point.value.card!, cloudBase: false } });
  // MSL never waits.
  store.writer.point({ site: { ...site, altitudePending: true } });
  store.writer.intent({ reference: 'msl' });
  expect(figure()).toBe('983 m <span class="point-ref">MSL');
});

it('opens Glide directly from the point card when the action is available', () => {
  const win = new Window(), glideFromHere = vi.fn();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div'), store = createPreviewStore(createStartup('', null).initial);
  store.writer.point({ open: true });
  try {
    render(<PointCard store={store} commands={{ glideFromHere, pointElsewhere: () => null } as never} />, host);
    const button = host.querySelector<HTMLButtonElement>('.point-head-tools > [data-point-action="glide"]')!;
    expect(host.querySelector('.point-actions [data-point-action="glide"]')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Glide');
    button.click();
    expect(glideFromHere).toHaveBeenCalledOnce();
  } finally {
    render(null, host);
    void win.happyDOM.close();
  }
});

it('puts Sounding and Meteogram as named icons under Windgram; a long press names one without opening it', () => {
  vi.useFakeTimers();
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial), hint = vi.fn(), pointAction = vi.fn();
  store.writer.point({ open: true, card: { ...values, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null } });
  try {
    render(<PointCard store={store} commands={{ hint, pointAction, pointElsewhere: () => null } as never} />, host);
    const actions = host.querySelector('.point-actions')!;
    expect([...actions.children].map(child => child.className)).toEqual(['point-action', 'point-action-icons']);
    const icons = [...actions.querySelectorAll<HTMLButtonElement>('.point-action-icons > button')];
    expect(icons.map(icon => [icon.dataset.pointAction, icon.getAttribute('aria-label'), icon.textContent])).toEqual([['sounding', 'Sounding (Skew-T)', ''], ['meteogram', 'Meteogram', '']]);
    const meteogram = icons[1]!;
    meteogram.dispatchEvent(new win.PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }) as unknown as Event);
    vi.advanceTimersByTime(500);
    meteogram.dispatchEvent(new win.PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }) as unknown as Event);
    meteogram.click();
    expect([hint.mock.calls.at(-1), pointAction.mock.calls.length]).toEqual([['Meteogram'], 0]);
    meteogram.click();
    expect(pointAction).toHaveBeenLastCalledWith('meteogram');
    // Off, an icon keeps its name.
    store.writer.forecast({ expired: true });
    render(<PointCard store={store} commands={{ hint, pointAction, pointElsewhere: () => null } as never} />, host);
    expect([icons[0]!.title, icons[0]!.getAttribute('aria-label')]).toEqual(['Sounding: This run has expired', 'Sounding: This run has expired']);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
    vi.useRealTimers();
  }
});

it('names the storm level once: a storm factor takes its word, any other hour gains it, and a build without it reads as before', () => {
  const words = (factor: StarFactor, storm: number | null, hazard = true, flags = 0) => hazardItems(assessed(factor, storm, hazard ? 'hazard' : 'valid', flags)).map(item => `${item.glyph}:${item.word}`);
  const lightning = 'storm:Storm, model lightning';
  // Level 3.
  expect([words('storm', 3), words('storms', 3), words('storm-nearby', 3)]).toEqual([[lightning], [lightning], [lightning]]);
  expect([words('showers', 3, true, STAR_FLAG_WET | STAR_FLAG_STORM), words('gusts', 3), words('climb', 3, false, STAR_FLAG_WET)])
    .toEqual([['rain:Showers', lightning], ['gust:Gusts', lightning], [lightning]]);
  // Level 2.
  expect([words('storm', 2), words('storm-nearby', 2), words('gusts', 2, true, STAR_FLAG_STORM | STAR_FLAG_WET), words('climb', 2, false, STAR_FLAG_STORM)])
    .toEqual([['storm:Storm'], ['storm:Storm'], ['gust:Gusts', 'storm:Storm'], ['storm:Storm']]);
  // Level 0: the factor's own words and the storm-nearby flag, as before.
  expect([words('storms', 0), words('storm-nearby', 0), words('gusts', 0, true, STAR_FLAG_STORM), words('climb', 0, false), words('showers', 0, true, STAR_FLAG_STORM)])
    .toEqual([['storm:Storm'], ['storm:Storm nearby'], ['gust:Gusts', 'storm:Storm nearby'], [], ['rain:Showers']]);
  // No layer: today's rule exactly, never the level-3 word.
  for (const [factor, flags, hazard] of [['storm', 0, true], ['gusts', STAR_FLAG_STORM | STAR_FLAG_WET, true], ['climb', STAR_FLAG_WET, false]] as const) {
    expect(words(factor, null, hazard, flags)).toEqual(words(factor, 0, hazard, flags));
  }
  expect(verdict({ status: 'hazard', stars: null, factor: 'storm', storm: 3 })).toContain('aria-label="Storm, model lightning"');
  // An unrated hour shows only its storm, so the red ring keeps its reason.
  // Without onToggleCue, Verdict renders a non-interactive span; with onToggleCue, a focusable button.
  expect(verdict({ status: 'unavailable', stars: null, factor: 'climb', flags: STAR_FLAG_WET, storm: 2 })).toMatch(/^<span class="point-hazard" role="img" aria-label="Storm" title="Storm">/);
  expect(renderToString(<Verdict stars={stars({ status: 'unavailable', stars: null, factor: 'climb', flags: STAR_FLAG_WET, storm: 2 })} onToggleCue={() => {}} />))
    .toMatch(/^<button type="button" class="point-hazard" aria-label="Storm" title="Storm" aria-expanded="false">/);
  expect(verdict({ status: 'unavailable', stars: null, storm: 0 })).toBe('');
});

it('gives a ring hour its storm glyph and an undecided storm level the no-data glyph', () => {
  // The ring caps a rated hour at 1 star: the card now shows the storm the launch and route already show.
  const ring = verdict({ stars: 1, factor: 'storm-nearby', flags: STAR_FLAG_STORM, text: '1★ (storm nearby)' });
  expect(ring).toContain('1★');
  expect(ring).toContain('aria-label="Storm nearby"');
  expect(ring).not.toContain('data-hazard');
  expect(verdict({ stars: 2, factor: 'storms', flags: STAR_FLAG_STORM })).toContain('aria-label="Storm nearby"');
  // A storm level the build could not decide reads as missing; a decided level 0 reads as before.
  expect(verdict({ storm: null, ...{ factor: 'climb' } })).not.toContain('No storm data');
  const unknown = stars({});
  expect(renderToString(<Verdict stars={{ ...unknown, stormLevel: { kind: 'unknown' }, missing: ['storm'] }} />)).toContain('aria-label="No storm data"');
  expect(renderToString(<Verdict stars={{ ...stars({ status: 'hazard', stars: null, factor: 'storm' }), missing: ['storm'] }} />)).not.toContain('No storm data');
  // Not at night; still on an hour capped for missing data, which may name other checks.
  expect(renderToString(<Verdict stars={{ ...stars({ stars: 0, factor: 'night' }), missing: ['storm'] }} />)).not.toContain('No storm data');
  expect(renderToString(<Verdict stars={{ ...stars({ stars: 3, factor: 'hazard-data-missing' }), missing: ['storm'] }} />)).toContain('No storm data');
});

it('shows the airspace box and <5 km nearby badge that open the inspector, unless actions are off', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial), hint = vi.fn(), pointAction = vi.fn();
  const airspace = { kind: 'nogo', cls: '', inside: true, top: 'FL100', bottom: 'SFC', tags: ['R 16 SFC–FL100', 'TMA C FL10'] } as const;
  const box = (over: object = {}) => {
    store.writer.point({ open: true, airspace, card: { ...values, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: stars({ text: '3.5★' }) }, ...over });
    render(<PointCard store={store} commands={{ hint, pointAction, pointElsewhere: () => null } as never} />, host);
    return host.querySelector<HTMLElement>('.point-airspace');
  };
  try {
    const shown = box({ at: { lat: 45.9, lon: 6.1 } })!;
    expect(shown.textContent).toBe('FL100SFC+1');
    expect(shown.querySelector('[data-inside][data-kind="nogo"]')).not.toBeNull();
    shown.click();
    expect(pointAction).not.toHaveBeenCalled();
    expect(hint).not.toHaveBeenCalled();
    expect(box({ airspace: { ...airspace, kind: 'ctl', cls: 'D', inside: false, tags: ['CTR'] } })!.textContent).toBe('DFL100SFC');
    // Muted hollow nearby badge when no airspace is overhead but a ctl/nogo/danger zone lies within 5 km.
    const nearby = box({ airspace: null, airspaceNearby: true })!;
    expect(nearby.classList.contains('point-airspace-nearby')).toBe(true);
    expect(nearby.textContent).toBe('<5.0 km');
    expect(nearby.getAttribute('aria-label')).toBe('Airspace within 5.0 km');
    // Imperial units format the 5 km radius via formatLateralDist.
    store.writer.intent({ units: 'imperial' });
    const nearbyImperial = box({ airspace: null, airspaceNearby: true })!;
    expect(nearbyImperial.textContent).toBe('<3.1 mi');
    expect(nearbyImperial.getAttribute('aria-label')).toBe('Airspace within 3.1 mi');
    store.writer.intent({ units: 'metric' });
    // An expired run: the box stays, the tap does nothing.
    store.writer.forecast({ expired: true });
    const off = box({ airspace })!;
    expect(off.getAttribute('aria-disabled')).toBe('true');
    off.click();
    expect(pointAction).not.toHaveBeenCalled();
    expect(hint).not.toHaveBeenCalled();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('colours the dial face by the worse of wind and gust, and as a hazard once the launch gust puts launches off', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial);
  const dial = (over: Partial<PointCardValues>) => {
    store.writer.point({ open: true, card: { ...values, launchGustKmh: null, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null, ...over } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    return [host.querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg'), [...host.querySelectorAll('.rose-num')].map(text => text.textContent)];
  };
  try {
    const gusty = dial({ windMps: 1.4, gustMps: 9.7, launchGustKmh: 35 });
    // 5 G35: the face takes the gust's colour, not the calm wind's; the gust rounds up.
    expect(gusty[0]).toBe(windSwatch(9.7)!.bg);
    expect(gusty[0]).not.toBe(windSwatch(1.4)!.bg);
    expect(gusty[1]).toEqual(['5', 'km/h', 'G35']);
    // A gust under the wind (an interval mean above an instant read) leaves the wind's colour and never displays G < sustained.
    const subGust = dial({ windMps: 6, gustMps: 1, launchGustKmh: 3.6 });
    expect(subGust[0]).toBe(windSwatch(6)!.bg);
    expect(subGust[1]).toEqual(['22', 'km/h', 'G22']);
    // Missing gust renders no G… text in the dial.
    expect(dial({ windMps: 5, gustMps: null, launchGustKmh: null })[1]).toEqual(['18', 'km/h']);
    // The launch mark's strong ground wind (28 km/h) is off too, whatever the gust.
    expect(dial({ windMps: 28 / 3.6, gustMps: null })[0]).toBe('var(--av-hazard)');
    expect(dial({ windMps: 27.9 / 3.6, gustMps: null })[0]).toBe(windSwatch(27.9 / 3.6)!.bg);
    // From the launch mark's raw off gust (36 km/h) the face is the hazard, and interval-maximum or instantaneous gusts show their support.
    expect(dial({ windMps: 1.4, gustMps: 10, launchGustKmh: 36, gustWindowH: 1 })).toEqual(['var(--av-hazard)', ['5', 'km/h', 'G36', '1h max']]);
    expect(dial({ windMps: 1.4, gustMps: 9.7, launchGustKmh: 35.9, gustWindowH: 3 })[1]).toEqual(['5', 'km/h', 'G35', '3h max']);
    expect(dial({ windMps: 1.4, gustMps: 9.7, launchGustKmh: 35.9, gustWindowH: 0 })[1]).toEqual(['5', 'km/h', 'G35', 'instant']);
    expect(host.querySelector('.rose-gust-window')?.getAttribute('y')).toBe('62');
    // South launch sector clears the gust-window label below the green arc.
    store.writer.point({ open: true, site: { lat: 46, lon: 7, wind: 2 << 8 }, card: { ...values, windMps: 1.4, gustMps: 9.7, launchGustKmh: 35.9, gustWindowH: 0, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    expect(host.querySelector('.rose-gust-window')?.getAttribute('y')).toBe('70');
    store.writer.point({ site: undefined });
    expect(dial({ windMps: 1.4, gustMps: 9.7, launchGustKmh: 35.9, gustWindowH: null })[1]).toEqual(['5', 'km/h', 'G35']);
    expect(dial({ windMps: 1.4, gustMps: 12.5, launchGustKmh: 35.9 })[0]).not.toBe('var(--av-hazard)');
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('keeps .point-settings a direct child of the card, apart from nested #point-build-details', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial);
  store.writer.point({ open: true, expanded: true, location: '46.500°, 10.000°' });
  try {
    render(<PointPanel store={store} commands={{ closePoint: () => {}, togglePointFull: () => {}, toggleSaved: () => {}, retryPacks: () => {}, refreshPointDiagnostics: () => {} } as never} />, host);
    const card = host.querySelector<HTMLElement>('#point-card')!;
    const settings = card.querySelector<HTMLDetailsElement>('#point-settings')!;
    const buildDetails = card.querySelector<HTMLDetailsElement>('#point-build-details')!;

    // Nested #point-build-details open inside closed #point-settings must NOT match (> .point-settings[open]),
    // whereas the old :has([open]) selector falsely matched it.
    settings.open = false;
    buildDetails.open = true;
    expect(card.matches('.point-card:has([open])')).toBe(true);
    expect(card.querySelector(':scope > .point-settings[open]')).toBeNull();

    // Direct child #point-settings open MUST match (> .point-settings[open]).
    settings.open = true;
    expect(card.querySelector(':scope > .point-settings[open]')).toBe(settings);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('shows a lee warning in WindRose when 750 m wind blows from behind the launch, and stays normal on-sector', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial);
  const east = 2 << 2 | 2 << 4 | 2 << 6;
  const show = (fromDeg: number, kmh = 28) => {
    store.writer.point({ open: true, location: 'East Launch', site: { lat: 46, lon: 7, wind: east },
      card: { windFromDeg: 90, windMps: 8 / 3.6, gustMps: null, launchGustKmh: null, aloft: { mps: kmh / 3.6, fromDeg }, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    return host.querySelector<SVGElement>('.point-rose')!;
  };
  try {
    const lee = show(270);
    expect(lee.hasAttribute('data-lee')).toBe(true);
    expect(lee.querySelector('.rose-lee')?.textContent).toBe('LEE');
    expect(lee.querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe('var(--av-hazard)');
    expect(lee.querySelector('.rose-ring')!.hasAttribute('data-hazard')).toBe(true);
    expect(lee.getAttribute('aria-label')).toContain('Lee aloft 28 km/h W');

    const on = show(90);
    expect(on.hasAttribute('data-lee')).toBe(false);
    expect(on.querySelector('.rose-lee')).toBeNull();
    expect(on.querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe(windSwatch(8 / 3.6)!.bg);
    expect(on.querySelector('.rose-ring')!.hasAttribute('data-hazard')).toBe(false);
    expect(on.getAttribute('aria-label')).not.toContain('Rough');
    expect(show(90, 35).getAttribute('aria-label')).toContain('Rough aloft 35 km/h E');
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('renders WindRose off on sourced-sector tailwinds >= 10 km/h and stays normal below 10 km/h or on estimated sectors', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial);
  const south = 2 << 8;
  const show = (kmh: number, fromDeg: number, site: { wind?: number; windEstimated?: true } = { wind: south }) => {
    store.writer.point({ open: true, location: 'South Launch', site: { lat: 40.457, lon: -111.902, ...site },
      card: { windFromDeg: fromDeg, windMps: kmh / 3.6, gustMps: null, launchGustKmh: null, aloft: { mps: 10 / 3.6, fromDeg: 180 }, liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1, stars: null } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    return host.querySelector<SVGElement>('.point-rose')!;
  };
  try {
    // 14 km/h northerly tailwind on south launch -> off (hazard face).
    expect(show(14, 0).querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe('var(--av-hazard)');
    expect(show(10, 0).getAttribute('aria-label')).toContain('Tailwind');
    expect(show(9, 0).getAttribute('aria-label')).not.toContain('Tailwind');
    expect(show(14, 0, { wind: south, windEstimated: true }).getAttribute('aria-label')).not.toContain('Tailwind');
    // Exact 10 km/h threshold -> off (hazard face).
    expect(show(10, 0).querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe('var(--av-hazard)');
    // 9 km/h light valley breeze from behind -> normal wind swatch.
    expect(show(9, 0).querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe(windSwatch(9 / 3.6)!.bg);
    // Terrain-estimated sectors -> normal wind swatch (no direction verdict against estimated sectors).
    expect(show(14, 0, { wind: south, windEstimated: true }).querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe(windSwatch(14 / 3.6)!.bg);
    // On-sector southerly 14 km/h -> normal wind swatch.
    expect(show(14, 180).querySelector<SVGElement>('.rose-face')!.style.getPropertyValue('--swatch-bg')).toBe(windSwatch(14 / 3.6)!.bg);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('marks a point standing on the model\'s ground as approximate and measures nothing from it; a launch keeps its catalogue height', () => {
  const store = createPreviewStore(createStartup('', null).initial);
  const card = () => renderToString(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />);
  const lift = { ...values, liftMslM: 1432, liftAglM: 219, dryTopMslM: 1600, dryTopAglM: 387, cloudBase: true, noLift: false, stars: null, climbMps: 1 };
  store.writer.point({ open: true, location: '', elevationM: 1213, elevationModel: true, card: lift });
  expect(card()).toContain('<span class="sr-only">Model ground </span>≈1,213 m');
  expect(card()).toContain('<span>1,432 m <span class="point-ref">MSL</span></span>');
  expect(card()).toContain('dry top 1,600 m MSL');
  expect(card()).not.toContain('AGL');
  expect(card()).not.toContain('219 m');
  // Site terrain under the point: its heights as before.
  store.writer.point({ elevationModel: false });
  expect(card()).not.toContain('≈');
  expect(card()).toContain('219 m <span class="point-ref">AGL');
  // A launch whose height is still loading stands on the model's ground meanwhile.
  store.writer.point({ location: 'Ben Lomond', elevationModel: true, site: { lat: -45, lon: 168.6, altitudePending: true } });
  expect(card()).toContain('≈1,213 m');
  // A launch with its catalogue height, though the ground came from the model.
  store.writer.point({ location: 'Ben Lomond', elevationModel: true, site: { lat: -45, lon: 168.6, altitude: 1748 } });
  expect(card()).toContain('1,748 m <span class="point-ref">MSL');
  expect(card()).not.toContain('≈');
  // Map DEM ground on an uncatalogued summit without siteTerrain: no ≈, <Terrain> shows Ground vs Model ground, lift stays MSL-only.
  store.writer.point({
    location: '', site: null, elevationM: 1508, elevationModel: false,
    series: { layers: [], frames: [] } as never,
    card: { ...lift, modelGroundM: 1213 }
  });
  expect(card()).toContain('1,508 m <span class="point-ref">MSL');
  expect(card()).not.toContain('≈');
  expect(card()).toContain('<span>1,432 m <span class="point-ref">MSL</span></span>');
  expect(card()).toContain('dry top 1,600 m MSL');
  expect(card()).not.toContain('AGL');
  expect(card()).toContain('Model ground');
  expect(card()).toContain('1,213');
  // Fine-grid siteTerrain: AGL heights only while the shown ground is that siteTerrain.
  const siteTerrain = { status: 'valid', elevationM: 1490 };
  store.writer.point({ elevationM: 1490, series: { layers: [], frames: [], siteTerrain } as never });
  expect(card()).toContain('219 m <span class="point-ref">AGL');
  store.writer.point({ elevationM: 1508 });
  expect(card()).not.toContain('AGL');
});

it('links to the current launch and hour, including starred launches, and drops stale destinations', () => {
  const win = new Window({ url: 'https://windmark.test/' });
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const store = createPreviewStore(createStartup('?model=gfs&ref=msl', null).initial);
  const link = () => {
    render(<PointCard store={store} commands={{ pointElsewhere: () => null } as never} />, host);
    return host.querySelector<HTMLAnchorElement>('a.point-place-edit');
  };
  try {
    const site = { lat: 38.8706, lon: -78.45 };
    store.writer.point({ open: true, location: 'Woodstock', site, saved: true, validMs: Date.parse('2026-12-19T18:00Z') });
    expect(link()?.pathname).toBe('/launches/@38.87060,-78.45000');
    expect(new URLSearchParams(link()!.search).get('t')).toBe('2026-12-19T18:00:00.000Z');
    store.writer.point({ validMs: Date.parse('2026-12-19T19:00Z') });
    const query = new URLSearchParams(link()!.search);
    expect(Object.fromEntries(query)).toMatchObject({ model: 'gfs', ref: 'msl', t: '2026-12-19T19:00:00.000Z' });
    store.writer.point({ location: 'Planfait', site: { lat: 45.85, lon: 6.22 }, saved: false });
    expect(link()?.pathname).toBe('/launches/@45.85000,6.22000');
    expect(link()?.getAttribute('aria-label')).toBe('Planfait, open launch page');
    store.writer.forecast({ pendingModel: 'icon' });
    const loading = link()!;
    expect(loading.hasAttribute('href')).toBe(false);
    expect(loading.getAttribute('role')).toBe('link');
    expect(loading.getAttribute('tabindex')).toBe('0');
    expect(loading.getAttribute('aria-disabled')).toBe('true');
    expect(loading.title).toBe('Loading the model');
    expect(loading.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)).toBe(false);
    store.writer.forecast({ pendingModel: null, expired: true });
    const expired = link()!;
    expect(expired.hasAttribute('href')).toBe(false);
    expect(expired.getAttribute('role')).toBe('link');
    expect(expired.getAttribute('tabindex')).toBe('0');
    expect(expired.getAttribute('aria-disabled')).toBe('true');
    expect(expired.title).toBe('This run has expired');
    expect(expired.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)).toBe(false);
    store.writer.forecast({ expired: false });
    store.writer.point({ expanded: true });
    expect(link()).toBeNull();
    store.writer.point({ expanded: false, open: false });
    expect(link()).toBeNull();
    store.writer.point({ open: true, site: { ...site, own: true }, location: 'My field', saved: true });
    expect(link()).toBeNull();
    store.writer.point({ site: null, location: '38.87°, -78.45°', saved: false });
    expect(link()).toBeNull();
  } finally {
    render(null, host);
    vi.unstubAllGlobals();
    void win.happyDOM.close();
  }
});

it('keeps the ground height under the launch name or selected hour', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const store = createPreviewStore(createStartup('', null).initial);
  const commands = { pointElsewhere: () => null } as never;
  try {
    store.writer.point({
      open: true,
      location: 'Treble Cone',
      elevationM: 1260,
      site: { lat: -44.633, lon: 168.896, altitude: 1960 },
      card: { ...values, liftMslM: 2400, liftAglM: 1140, cloudBase: false, noLift: false, climbMps: 1.5, stars: null }
    });
    render(<PointCard store={store} commands={commands} />, host);
    const title = host.querySelector('.point-summary-head > .point-summary-title')!;
    expect(title).not.toBeNull();
    expect(title.querySelector('.point-summary-name .point-summary-place')?.textContent).toBe('Treble Cone');
    expect(title.querySelector('.point-summary-elev')?.textContent).toBe('1,960 m MSL');
    expect(host.querySelector('.point-summary-head > .point-summary-elev')).toBeNull();

    store.writer.point({ site: undefined, location: '', elevationM: 1260, validMs: Date.parse('2026-07-15T15:00Z') });
    store.writer.forecast({ timeZone: 'Asia/Kathmandu' });
    render(<PointCard store={store} commands={commands} />, host);
    expect(title.querySelector('strong')?.textContent).toBe('20:45');
    expect(title.querySelector('.point-summary-elev')?.textContent).toBe('1,260 m MSL');
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('builds hazard cue details for wind level/speed, gust window, rain, and missing checks', () => {
  // Wind aloft at 750 m AGL in metric and imperial units.
  const aloftCard = { ...values, aloft: { mps: 15.3, fromDeg: 270 } } as PointCardValues;
  expect(hazardCue(stars({ status: 'hazard', stars: null, factor: 'wind-aloft', text: 'Hazard: strong wind aloft' }), aloftCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind aloft',
    details: ['750 m AGL 55 km/h W'],
    text: 'Hazard: strong wind aloft · 750 m AGL 55 km/h W'
  });
  const aloft750Card = { ...values, aloft: { mps: 12.5, fromDeg: 315 } } as PointCardValues;
  expect(hazardCue(stars({ status: 'hazard', stars: null, factor: 'wind-aloft', text: 'Hazard: strong wind aloft' }), aloft750Card, 'imperial')).toEqual({
    lead: 'Hazard: strong wind aloft',
    details: ['2,461 ft AGL 28 mph NW'],
    text: 'Hazard: strong wind aloft · 2,461 ft AGL 28 mph NW'
  });
  // Low-level wind at 10 m.
  const windLowCard = { ...values, windMps: 45 / 3.6, windFromDeg: 270 } as PointCardValues;
  expect(hazardCue(stars({ status: 'hazard', stars: null, factor: 'wind-low', text: 'Hazard: strong wind near the ground' }), windLowCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind near the ground',
    details: ['10 m 45 km/h W'],
    text: 'Hazard: strong wind near the ground · 10 m 45 km/h W'
  });
  expect(hazardCue(stars({ status: 'hazard', stars: null, factor: 'wind-low', text: 'Hazard: strong wind near the ground' }), windLowCard, 'imperial')).toEqual({
    lead: 'Hazard: strong wind near the ground',
    details: ['10 m 28 mph W'],
    text: 'Hazard: strong wind near the ground · 10 m 28 mph W'
  });
  // Gust hazard with interval-maximum window, instantaneous gust, and unknown window.
  const gustStars = stars({ status: 'hazard', stars: null, factor: 'gusts', text: 'Hazard: gusts' });
  expect(hazardCue(gustStars, { ...values, gustMps: 45 / 3.6, gustWindowH: 3 } as PointCardValues, 'metric').details).toEqual(['Gusts 45 km/h (3 h max)']);
  expect(hazardCue(gustStars, { ...values, gustMps: 45 / 3.6, gustWindowH: 1 } as PointCardValues, 'metric').details).toEqual(['Gusts 45 km/h (1 h max)']);
  expect(hazardCue(gustStars, { ...values, gustMps: 45 / 3.6, gustWindowH: 0 } as PointCardValues, 'metric').details).toEqual(['Gusts 45 km/h (instant)']);
  expect(hazardCue(gustStars, { ...values, gustMps: 45 / 3.6, gustWindowH: null } as PointCardValues, 'metric').details).toEqual(['Gusts 45 km/h']);
  // Liquid-equivalent precip hazard and wet advisory surface >= 0.05 mm/h with interval length & total; trace (< 0.05 mm/h) and non-wet hours omit it.
  expect(hazardCue({ ...stars({ status: 'hazard', stars: null, factor: 'rain', text: 'Hazard: precip' }), rain: { state: 'value', mmPerHour: 2.4 } }, values, 'metric').details).toEqual(['Precip 2.4 mm/h']);
  // Frozen-precipitation case: sub-freezing precip uses "Precip" (never claims "Rain") and reports 1h mean + total.
  expect(hazardCue(
    { ...stars({ status: 'hazard', stars: null, factor: 'rain', text: 'Hazard: precip' }), rain: { state: 'value', mmPerHour: 2.0 } },
    { ...values, precipWindowH: 1 },
    'metric'
  ).details).toEqual(['Precip 2.0 mm/h (1h mean, 2.0 mm)']);
  // Concentrated shower spanning GFS hours 72-75 (9.0 mm total -> 3.0 mm/h 3h outlook mean): distinct from 1h rate and surfaces total in metric & imperial.
  const showerStars = { ...stars({ status: 'hazard', stars: null, factor: 'showers', text: 'Hazard: showers' }), rain: { state: 'value' as const, mmPerHour: 3.0 } };
  expect(hazardCue(showerStars, { ...values, precipWindowH: 3, precipOutlook: true }, 'metric').details).toEqual(['Precip 3.0 mm/h (3h outlook mean, 9.0 mm)']);
  expect(hazardCue(showerStars, { ...values, precipWindowH: 3, precipOutlook: true }, 'imperial').details).toEqual(['Precip 0.12 in/h (3h outlook mean, 0.35 in)']);
  expect(hazardCue(showerStars, { ...values, precipWindowH: 1 }, 'metric').details).toEqual(['Precip 3.0 mm/h (1h mean, 3.0 mm)']);
  expect(hazardCue({ ...stars({ flags: STAR_FLAG_WET, text: '3.5★ (limited by climb) · precip' }), rain: { state: 'value', mmPerHour: 0.02 } }, values, 'metric').details).toEqual([]);
  expect(hazardCue({ ...stars({ factor: 'climb', text: '3.5★ (limited by climb)' }), rain: { state: 'value', mmPerHour: 0.3 } }, values, 'metric').details).toEqual([]);
  // Missing checks.
  const missingStars: PointCardStars = { ...stars({ stars: 3, factor: 'hazard-data-missing', text: '3★ (missing data)' }), missing: ['cape', 'storm', 'wind-profile'] };
  expect(hazardCue(missingStars, values, 'metric')).toEqual({
    lead: '3★ (missing data)',
    details: ['Missing: CAPE, storm, wind profile'],
    text: '3★ (missing data) · Missing: CAPE, storm, wind profile'
  });
});

it('reports triggering band wind peaks in hazardCue and omits sub-threshold fixed-level samples (#702)', () => {
  const windLowHazard = stars({ status: 'hazard', stars: null, factor: 'wind-low', text: 'Hazard: strong wind near the ground' });
  const windAloftHazard = stars({ status: 'hazard', stars: null, factor: 'wind-aloft', text: 'Hazard: strong wind aloft' });
  const windLowCap = stars({ status: 'valid', stars: 2.5, factor: 'wind-low', text: '2.5★ (strong wind near the ground)' });
  const windAloftCap = stars({ status: 'valid', stars: 2.5, factor: 'wind-aloft', text: '2.5★ (strong wind aloft)' });

  // 1. Low-band 54 km/h shear peak at 300 m AGL over 7 km/h 10 m surface wind.
  const lowShearCard: PointCardValues = {
    ...values, windMps: 7 / 3.6, windFromDeg: 270,
    lowBandWind: { mps: 54 / 3.6, fromDeg: 270, aglM: 300 }
  };
  expect(hazardCue(windLowHazard, lowShearCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind near the ground',
    details: ['300 m AGL 54 km/h W'],
    text: 'Hazard: strong wind near the ground · 300 m AGL 54 km/h W'
  });
  expect(hazardCue(windLowHazard, lowShearCard, 'imperial')).toEqual({
    lead: 'Hazard: strong wind near the ground',
    details: ['984 ft AGL 34 mph W'],
    text: 'Hazard: strong wind near the ground · 984 ft AGL 34 mph W'
  });

  // 2. Aloft-band 72 km/h peak at 1,800 m AGL over 11 km/h 750 m AGL wind.
  const aloftPeakCard: PointCardValues = {
    ...values, aloft: { mps: 11 / 3.6, fromDeg: 270 },
    aloftBandWind: { mps: 72 / 3.6, fromDeg: 270, aglM: 1800 }
  };
  expect(hazardCue(windAloftHazard, aloftPeakCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind aloft',
    details: ['1,800 m AGL 72 km/h W'],
    text: 'Hazard: strong wind aloft · 1,800 m AGL 72 km/h W'
  });
  expect(hazardCue(windAloftHazard, aloftPeakCard, 'imperial')).toEqual({
    lead: 'Hazard: strong wind aloft',
    details: ['5,906 ft AGL 45 mph W'],
    text: 'Hazard: strong wind aloft · 5,906 ft AGL 45 mph W'
  });

  // 3. Absent/incomplete profile with sub-threshold 10 m / 750 m AGL samples omits unrelated wind while keeping lead & other details.
  const calmFixedCard: PointCardValues = {
    ...values, windMps: 7 / 3.6, windFromDeg: 270, aloft: { mps: 11 / 3.6, fromDeg: 270 }, gustMps: 45 / 3.6, gustWindowH: 1
  };
  expect(hazardCue(windLowHazard, calmFixedCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind near the ground',
    details: [],
    text: 'Hazard: strong wind near the ground'
  });
  expect(hazardCue({ ...windAloftHazard, hazards: [{ id: 'wind-aloft' }, { id: 'gusts' }], missing: ['wind-profile'] }, calmFixedCard, 'metric')).toEqual({
    lead: 'Hazard: strong wind aloft',
    details: ['Gusts 45 km/h (1 h max)', 'Missing: wind profile'],
    text: 'Hazard: strong wind aloft · Gusts 45 km/h (1 h max) · Missing: wind profile'
  });
  // Cap hours omit speeds at or below the 15 km/h wind cap anchor and report speeds above it.
  expect(hazardCue(windLowCap, calmFixedCard, 'metric').details).toEqual([]);
  expect(hazardCue(windAloftCap, calmFixedCard, 'metric').details).toEqual([]);
  expect(hazardCue(windLowCap, { ...calmFixedCard, lowBandWind: { mps: 24 / 3.6, fromDeg: 270, aglM: 300 } }, 'metric').details).toEqual(['300 m AGL 24 km/h W']);
  expect(hazardCue(windAloftCap, { ...calmFixedCard, aloftBandWind: { mps: 26 / 3.6, fromDeg: 180, aglM: 1000 } }, 'metric').details).toEqual(['1,000 m AGL 26 km/h S']);

  // 4. 10 m surface gale band peak formats as 10 m in both metric and imperial.
  const surfaceGaleCard: PointCardValues = {
    ...values, windMps: 45 / 3.6, windFromDeg: 270,
    lowBandWind: { mps: 45 / 3.6, fromDeg: 270, aglM: 10 }
  };
  expect(hazardCue(windLowHazard, surfaceGaleCard, 'metric').details).toEqual(['10 m 45 km/h W']);
  expect(hazardCue(windLowHazard, surfaceGaleCard, 'imperial').details).toEqual(['10 m 28 mph W']);
});

it('renders a focusable hazard button that opens a detailed tap cue with chart action and preserves AirspaceBox click isolation', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const ac = new AbortController();
  const popovers = createDismissStack(document, ac.signal);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const store = createPreviewStore(createStartup('', null).initial);
  const hint = vi.fn(), pointAction = vi.fn();
  const airspace = { kind: 'ctl', cls: 'D', inside: false, top: 'FL100', bottom: 'SFC', tags: ['CTR'] } as const;
  const renderCard = () => render(<PointCard store={store} commands={{ hint, pointAction, pointElsewhere: () => null } as never} />, host);
  try {
    // 1. Wind-aloft hazard + gust window + missing check: button is focusable, tap opens cue with details + Windgram action.
    const windAloftStars: PointCardStars = {
      ...stars({ status: 'hazard', stars: null, factor: 'wind-aloft', text: 'Hazard: strong wind aloft' }),
      hazards: [{ id: 'wind-aloft' }, { id: 'gusts' }],
      missing: ['wind-profile']
    };
    const hourA = Date.parse('2026-07-01T12:00:00Z'), hourB = Date.parse('2026-07-01T13:00:00Z');
    store.writer.point({
      open: true,
      validMs: hourA,
      airspace,
      card: {
        ...values,
        gustMps: 44 / 3.6,
        gustWindowH: 3,
        aloft: { mps: 15, fromDeg: 270 },
        liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1,
        stars: windAloftStars
      }
    });
    renderCard();

    const badge = host.querySelector<HTMLButtonElement>('button.point-hazard')!;
    expect(badge).not.toBeNull();
    expect(badge.tagName).toBe('BUTTON');
    expect(badge.type).toBe('button');
    expect(badge.tabIndex).toBeGreaterThanOrEqual(0);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('#point-cue')).toBeNull();

    // Tapping the hazard badge opens the detailed cue without firing the line's hint.
    badge.click();
    await flush();
    expect(hint).not.toHaveBeenCalled();
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    expect(badge.getAttribute('aria-controls')).toBe('point-cue');
    const cue = host.querySelector<HTMLElement>('#point-cue')!;
    expect(cue).not.toBeNull();
    expect(cue.querySelector('strong')?.textContent).toBe('Hazard: strong wind aloft');
    expect([...cue.querySelectorAll('span')].map(el => el.textContent)).toEqual([
      '750 m AGL 54 km/h W',
      'Gusts 44 km/h (3 h max)',
      'Missing: wind profile'
    ]);

    // Dismiss-stack Escape respects popover ordering: a higher popover closes first, then #point-cue closes and restores focus.
    const higher = document.createElement('details');
    higher.className = 'pop';
    host.appendChild(higher);
    higher.open = true;
    higher.dispatchEvent(new win.Event('toggle') as unknown as Event);
    expect(popovers.closeTop(document.activeElement)).toBe(true);
    expect(higher.open).toBe(false);
    expect(host.querySelector('#point-cue')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('#point-cue .point-action')!.focus();
    expect(popovers.closeTop(document.activeElement)).toBe(true);
    await flush();
    expect(host.querySelector('#point-cue')).toBeNull();
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(badge);

    // Stepping to another hour and back must not resurrect the closed cue from stale cueAt.
    badge.click();
    await flush();
    expect(host.querySelector('#point-cue')).not.toBeNull();
    store.writer.point({ validMs: hourB });
    renderCard();
    await flush();
    expect(host.querySelector('#point-cue')).toBeNull();
    store.writer.point({ validMs: hourA });
    renderCard();
    await flush();
    expect(host.querySelector('#point-cue')).toBeNull();

    // Reopen and click the Windgram chart action.
    badge.click();
    await flush();
    host.querySelector<HTMLButtonElement>('#point-cue .point-action')!.click();
    await flush();
    expect(pointAction).toHaveBeenCalledWith('windgram');
    expect(host.querySelector('#point-cue')).toBeNull();

    // Tapping the verdict line outside the badge sends the enriched hint text.
    host.querySelector<HTMLElement>('.point-verdict')!.click();
    expect(hint).toHaveBeenLastCalledWith('Hazard: strong wind aloft · 750 m AGL 54 km/h W · Gusts 44 km/h (3 h max) · Missing: wind profile');

    // AirspaceBox click opens the lazy airspace inspector and stays isolated from both hint and hazard cue.
    hint.mockClear();
    pointAction.mockClear();
    store.writer.point({ at: { lat: 45.9, lon: 6.1 } });
    renderCard();
    const airspaceBtn = host.querySelector<HTMLButtonElement>('.point-airspace')!;
    airspaceBtn.click();
    await vi.waitFor(() => expect(host.querySelector('#airspace-inspector')).not.toBeNull());
    expect(pointAction).not.toHaveBeenCalled();
    expect(hint).not.toHaveBeenCalled();
    expect(host.querySelector('#point-cue')).toBeNull();

    // Closing the airspace inspector via dismiss-stack returns focus to the AirspaceBox button when focus was inside it.
    expect(popovers.closeTop(document.activeElement)).toBe(true);
    await flush();
    expect(host.querySelector('#airspace-inspector')).toBeNull();
    expect(document.activeElement).toBe(airspaceBtn);

    // Outside-click dismissal while focus is elsewhere must NOT steal focus back to .point-airspace.
    airspaceBtn.click();
    await vi.waitFor(() => expect(host.querySelector('#airspace-inspector')).not.toBeNull());
    const outsideBtn = document.createElement('button');
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();
    expect(popovers.pressOutside(outsideBtn)).toBe(false);
    await flush();
    expect(host.querySelector('#airspace-inspector')).toBeNull();
    expect(document.activeElement).toBe(outsideBtn);
    outsideBtn.remove();

    // Closing PointCard and reopening the same point must NOT zombie-reopen the inspector.
    airspaceBtn.click();
    await vi.waitFor(() => expect(host.querySelector('#airspace-inspector')).not.toBeNull());
    store.writer.point({ open: false });
    renderCard();
    await flush();
    expect(host.querySelector('#airspace-inspector')).toBeNull();
    store.writer.point({ open: true });
    renderCard();
    await flush();
    expect(host.querySelector('#airspace-inspector')).toBeNull();

    // Opening Windgram action closes the inspector and clears inspectorAt.
    host.querySelector<HTMLButtonElement>('.point-airspace')!.click();
    await vi.waitFor(() => expect(host.querySelector('#airspace-inspector')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-point-action="windgram"]')!.click();
    await flush();
    expect(host.querySelector('#airspace-inspector')).toBeNull();
    expect(pointAction).toHaveBeenCalledWith('windgram');

    // Missing-check-only badge (no storm data) opens cue and omits Windgram button when run is expired.
    store.writer.forecast({ expired: true });
    store.writer.point({
      open: true,
      card: {
        ...values,
        liftMslM: 1500, liftAglM: 600, cloudBase: false, noLift: false, climbMps: 1,
        stars: { ...stars({ stars: 3, factor: 'hazard-data-missing', text: '3★ (missing data)' }), missing: ['cape', 'storm'] }
      }
    });
    renderCard();
    host.querySelector<HTMLButtonElement>('button.point-hazard')!.click();
    await flush();
    const expiredCue = host.querySelector<HTMLElement>('#point-cue')!;
    expect(expiredCue.textContent).toContain('3★ (missing data)');
    expect(expiredCue.textContent).toContain('Missing: CAPE, storm');
    expect(expiredCue.querySelector('.point-action')).toBeNull();
  } finally {
    ac.abort();
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('DayStrip exposes valid numeric ARIA slider values for night frames, supports Home/End, and renders minute-aware ticks', () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const DomKeyEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const onHour = vi.fn();
  const hours = [
    { id: '2026-07-12T04:00:00Z', validMs: Date.parse('2026-07-12T04:00:00Z'), stars: 1 }, // 06:00 Zurich
    { id: '2026-07-12T07:00:00Z', validMs: Date.parse('2026-07-12T07:00:00Z'), stars: 3 }, // 09:00 Zurich
    { id: '2026-07-12T10:00:00Z', validMs: Date.parse('2026-07-12T10:00:00Z'), stars: 4 }, // 12:00 Zurich
    { id: '2026-07-12T16:00:00Z', validMs: Date.parse('2026-07-12T16:00:00Z'), stars: 2 }  // 18:00 Zurich
  ];
  const renderStrip = (validMs: number, timeZone = 'Europe/Zurich', list = hours) => {
    render(<DayStrip hours={list} validMs={validMs} timeZone={timeZone} theme="stone" onHour={onHour} />, host);
    return host.querySelector<HTMLElement>('.point-day[role="slider"]')!;
  };
  try {
    // Early night frame (02:00 local): valid numeric aria-valuenow=0, never undefined.
    const early = renderStrip(Date.parse('2026-07-12T00:00:00Z'));
    expect(early.getAttribute('aria-valuemin')).toBe('0');
    expect(early.getAttribute('aria-valuemax')).toBe('3');
    expect(early.getAttribute('aria-valuenow')).toBe('0');
    expect(early.getAttribute('aria-valuetext')).toBe('02:00');

    // Home and End work from night frames and jump to first/last selectable frame.
    const endEvt = new DomKeyEvent('keydown', { key: 'End', bubbles: true, cancelable: true });
    early.dispatchEvent(endEvt);
    expect(endEvt.defaultPrevented).toBe(true);
    expect(onHour).toHaveBeenLastCalledWith('2026-07-12T16:00:00Z', 'replace');

    const homeEvt = new DomKeyEvent('keydown', { key: 'Home', bubbles: true, cancelable: true });
    early.dispatchEvent(homeEvt);
    expect(homeEvt.defaultPrevented).toBe(true);
    expect(onHour).toHaveBeenLastCalledWith('2026-07-12T04:00:00Z', 'replace');

    // Late night frame (23:00 local): clamped to aria-valuemax.
    const late = renderStrip(Date.parse('2026-07-12T21:00:00Z'));
    expect(late.getAttribute('aria-valuenow')).toBe('3');
    expect(late.getAttribute('aria-valuetext')).toBe('23:00');

    // Mid-day frame (12:00 local): index 2 of 4 selectable frames, ArrowLeft/ArrowRight step cleanly.
    const mid = renderStrip(Date.parse('2026-07-12T10:00:00Z'));
    expect(mid.getAttribute('aria-valuenow')).toBe('2');
    expect(mid.getAttribute('aria-valuetext')).toBe('12:00');
    onHour.mockClear();
    mid.dispatchEvent(new DomKeyEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    expect(onHour).toHaveBeenLastCalledWith('2026-07-12T07:00:00Z', 'replace');
    mid.dispatchEvent(new DomKeyEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(onHour).toHaveBeenLastCalledWith('2026-07-12T16:00:00Z', 'replace');

    // Empty strip still exposes valid numeric ARIA bounds.
    const empty = renderStrip(Date.parse('2026-07-12T21:00:00Z'), 'Europe/Zurich', []);
    expect([empty.getAttribute('aria-valuemin'), empty.getAttribute('aria-valuemax'), empty.getAttribute('aria-valuenow')]).toEqual(['0', '0', '0']);

    // Asia/Kathmandu (+05:45): renders minute-aware ticks and valuetext.
    const kathmanduHours = [
      { id: '2026-07-12T01:00:00Z', validMs: Date.parse('2026-07-12T01:00:00Z'), stars: 2 },
      { id: '2026-07-12T07:00:00Z', validMs: Date.parse('2026-07-12T07:00:00Z'), stars: 4 }
    ];
    const ktm = renderStrip(Date.parse('2026-07-12T07:00:00Z'), 'Asia/Kathmandu', kathmanduHours);
    expect(ktm.getAttribute('aria-valuenow')).toBe('1');
    expect(ktm.getAttribute('aria-valuetext')).toBe('12:45');
    expect([...ktm.querySelectorAll('.point-day-hours > span')].map(el => el.textContent)).toEqual(['9:45', '12:45', '15:45', '18:45']);

    // Both icon disclosures retain their names without visible labels.
    const store = createPreviewStore(createStartup('', null).initial);
    store.writer.point({ open: true, card: { ...values, launchGustKmh: null, liftMslM: 1800, liftAglM: 800, cloudBase: false, noLift: false, climbMps: 1.2, sheared: true, stars: null } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    for (const name of ['Top of lift (TOL)', 'Sheared lift']) {
      const trigger = host.querySelector(`summary[aria-label="${name}"]`);
      expect(trigger?.querySelector('svg')).toBeTruthy();
      expect(trigger?.textContent).toBe('');
    }
    store.writer.point({ open: true, card: { ...values, launchGustKmh: null, liftMslM: 1800, liftAglM: 800, cloudBase: false, noLift: false, climbMps: 1.2, stars: null } });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    expect(host.querySelector('.point-sheared')).toBeNull();

    // Outside-domain point shows one short Outside <coverage> label in place of dashes, with no prose.
    store.writer.forecast({ build: { manifest: { model: 'icon-eu' } } as never });
    store.writer.point({ open: true, outside: true, failed: false, validMs: Date.parse('2026-07-12T10:00:00Z'), card: null });
    render(<PointCard store={store} commands={{ hint: vi.fn(), pointElsewhere: () => null } as never} />, host);
    expect(host.querySelector('.point-summary-failed')?.textContent).toBe('Outside ICON-EU');
    expect(host.querySelector('.point-summary-lines')).toBeNull();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});
