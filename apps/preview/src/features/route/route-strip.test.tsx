import { waitFor } from '~tests/wait-for.js';
import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { Window } from 'happy-dom';
import { renderToString } from 'preact-render-to-string';
import { openRouteSnowglobe, resetSnowglobeState, snowglobeRoute } from '../../app/snowglobe-state';
import { createStartup } from '../../app/startup';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { SITE_TILES } from '@av/client/site-version';
import { packWhole, servedBuilds, type Pack } from '@av/packs/store';
import { RouteStrip, type RouteActions } from './route-strip';
import { verdictBadge } from './route-verdict';
import { routeSampleValues } from '@av/client';
import { mountRouteSection, routeSectionLayout, routeSectionSvg } from '@av/windgram/route-section';
import { clearedGround, condition, conditionRuns, crux, integrateRoute, verdict as routeVerdict, type Verdict } from '@av/client/route/reading';
import { cumulativeM, planSamples, type RouteFrame } from '@av/client/route/model';
import { ownHour, hourCondition } from '@av/client/route/hours';
import type { SensitivityScenario } from '@av/client/route/sensitivity';
import { finishStarRating, rateStarColumn, starReasonCode } from '@av/soaring';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import * as airspace from '../airspace/airspace-query';
import { RouteProfileChart, chartGround, clockText, coarseClockText, blockedAlong, blockedInclusive, turnpointEtaMs, type RouteProfile } from './route-profile';

it('reprojects airspace when one terrain gap fills and another remains', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const read = vi.spyOn(airspace, 'airspaceAlong').mockResolvedValue({ zones: [], unknown: [] });
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const draw = (ground: Float32Array) => {
    const profile: RouteProfile = {
      points, cumulative: [0, 9000], startMs: 0, speedMps: 10, buildId: 'b', legSpeedMps: [10],
      legs: [], samples: [], values: [], groundAt: [0, 3000, 6000, 9000], ground, groundLow: ground, groundMid: ground, turnpointGround: []
    };
    render(<RouteProfileChart profile={profile} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!}
      timeZone="UTC" airspace loading={false} onScrub={() => {}} />, host);
  };
  try {
    draw(Float32Array.of(900, NaN, NaN, 900));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    act(() => draw(Float32Array.of(900, NaN, NaN, 900)));
    draw(Float32Array.of(900, 2100, NaN, 900));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1]![1].ground[1]).toBe(2100);
  } finally {
    render(null, host);
    read.mockRestore();
    void win.happyDOM.close();
  }
});

it('hatches unmatched airspace and retains matching warnings through rechecks and reopening', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private resize: () => void) {}
    observe(node: HTMLElement) {
      Object.defineProperties(node, { clientWidth: { value: 420 }, clientHeight: { value: 250 } });
      this.resize();
    }
    disconnect() {}
  });
  const host = document.createElement('div');
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const held = { zones: [{ kind: 'nogo' as const, boxed: true, tag: 'R', fromM: 0, toM: 9000, floorM: null, ceilingM: 1800 }], unknown: [] };
  let release!: () => void;
  const wait = new Promise<typeof held>(resolve => { release = () => resolve(held); });
  const read = vi.spyOn(airspace, 'airspaceAlong').mockImplementationOnce(() => wait).mockImplementation(() => new Promise(() => {}));
  const draw = (height: number, enabled = true, loading = true) => act(() => {
    const ground = Float32Array.of(height, height);
    const profile: RouteProfile = {
      points, cumulative: [0, 9000], startMs: 0, speedMps: 10, buildId: 'b', legSpeedMps: [10],
      legs: [], samples: [], values: [], groundAt: [0, 9000], ground, groundLow: ground, groundMid: ground, turnpointGround: [height, height]
    };
    render(<RouteProfileChart profile={profile} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!}
      timeZone="UTC" airspace={enabled} loading={loading} onScrub={() => {}} />, host);
  });
  const warning = () => host.querySelector('.wg-as-shade');
  const unknown = () => host.querySelector('.route-section-airspace-unknown');
  try {
    draw(NaN);
    await waitFor(() => expect(unknown()).not.toBeNull());
    expect(read).not.toHaveBeenCalled();
    draw(NaN, false, false);
    expect(unknown()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    draw(NaN, true, false);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(unknown()).not.toBeNull();
    release();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(unknown()).toBeNull();
    // Parent rechecks and reopening keep the known surface restriction after a DEM outage.
    draw(NaN, true, true);
    expect(warning()).not.toBeNull();
    expect(read).toHaveBeenCalledOnce();
    draw(NaN, false, false);
    expect(warning()).toBeNull();
    draw(NaN, true, false);
    expect(warning()).not.toBeNull();
    draw(900);
    expect(warning()).toBeNull();
    expect(unknown()).not.toBeNull();
  } finally {
    release();
    render(null, host);
    read.mockRestore();
    vi.unstubAllGlobals();
    void win.happyDOM.close();
  }
});

it('removes stale times, verdict and hour scores from visible and accessible summaries', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'old',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  const draw = (current: boolean) => renderToString(<RouteStrip
    points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current={current}
    taskBlocked={false} loading={!current} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f13"
    hours={{ day: '2026-12-08', days: [], hours: [13, 14, 15, 16].map(hour => ({ frame: 'f' + hour, hour, minute: 0 })) }}
    hourConditions={[{ condition: 'good', hazard: false }, { condition: 'hazard', hazard: true },
      { condition: 'nolift', hazard: true }, { condition: 'none', hazard: false }]} hoursStale={!current} actions={{} as RouteActions}
  />);
  const ready = draw(true);
  expect(ready).toContain('Top of lift 2,000 m');
  expect(ready).toContain('workable lift');
  expect(ready).toContain('Start 14:00, hazard"');
  expect(ready).toContain('Start 15:00, no lift, hazard on part');
  expect(ready.match(/data-hazard/g)).toHaveLength(1);
  expect(ready).toContain('Start 16:00, no forecast');
  const stale = draw(false);
  expect(stale).not.toContain('Top of lift');
  expect(stale).not.toContain('route-times');
  expect(stale).not.toContain('route-verdict');
  expect(stale).not.toContain('workable lift');
  expect(stale).toContain('Start 16:00, loading');
  expect(stale).not.toMatch(/data-(condition|hazard)/);
});

it('holds the arrival back while the profile still reads its ground speeds', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: [], pending: new Set([0])
  };
  const html = renderToString(<RouteStrip
    points={points} profile={profile} verdict={null} current taskBlocked={false} loading speedKmh={36} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek"
    selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }} hourConditions={null} hoursStale actions={{} as RouteActions}
  />);
  expect(html).toContain('→ …');
  expect(html).toContain('13:00 to loading');
  expect(html).not.toContain('13:16');
});

// route-verdict.test owns each verdict's tone, figure and words.
it('shows the verdict\'s words as a hint on a tap of its badge, without toggling the sheet', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const actions = { hint: vi.fn(), sheet: vi.fn() } as unknown as RouteActions;
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  try {
    render(<RouteStrip
      points={points} profile={profile} verdict={{ kind: 'headwind', leg: 1, mps: -20 / 3.6 }} current taskBlocked={false} loading={false} speedKmh={25} units="metric"
      theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek"
      selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }} hourConditions={[{ condition: 'good', hazard: false }]} hoursStale={false} actions={actions}
    />, host);
    host.querySelector<HTMLElement>('.route-verdict')!.click();
    expect(actions.hint).toHaveBeenCalledWith('Headwind 20 km/h on leg 2');
    expect(actions.sheet).not.toHaveBeenCalled();
    // The rest of the head still opens the profile.
    host.querySelector<HTMLElement>('.route-summary')!.click();
    expect(actions.sheet).toHaveBeenCalledTimes(1);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('keeps a gap in the drawn terrain where the ground before the landing is unknown', () => {
  const approach = [{ fromM: 9900, toM: 9930, m: 1000 }, { fromM: 9930, toM: 9960, m: NaN }, { fromM: 9960, toM: 9990, m: 1000 }];
  const ground = chartGround({ groundAt: [0, 5000, 10_000], ground: [1000, 1000, NaN], cumulative: [0, 10_000], turnpointGround: [1000, 1000], approach });
  const svg = routeSectionSvg({ width: 390, height: 300, lengthM: 10_000, system: 'metric', southern: false, columns: [], ground, turnpoints: [] });
  expect(ground.filter(point => Number.isNaN(point.m)).map(point => point.atM)).toEqual([9930, 9960]);
  expect(svg.match(/class="route-section-ground"/g)).toHaveLength(2);
});

it.each([undefined, { fromM: 39_855, toM: 39_925, m: 2320 }])('draws the least clearance from terrain to ceiling with approach %j', approach => {
  // 40 km over a 2,430 m crest at 26 km; the ceiling falls from 2,600 m to 2,300 m across it, so the least room lies between samples.
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.36 }], groundAt = Array.from({ length: 81 }, (_, i) => i * 500);
  const ground = Float32Array.from(groundAt, atM => 600 + 1830 * Math.max(0, 1 - Math.abs(atM - 26_000) / 9000));
  const samples = [0, 10_000, 20_000, 30_000, 40_000].map(atM => ({ atM, lat: 0, lon: atM / 111_000, leg: 0, etaMs: 0, frame: 'f13' }));
  const values = [2600, 2600, 2600, 2300, 2300].map(liftMslM => ({ ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM, climbMps: 2, wStarMps: 2.5 }));
  if (approach) ground[ground.length - 1] = approach.m;
  const profile: RouteProfile = {
    points, cumulative: [0, 40_000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples, values, approach: approach && [approach], groundAt, ground, groundLow: ground, groundMid: ground, turnpointGround: [600, 600]
  };
  const least = crux(profile, samples, values)!, verdict = routeVerdict(samples, values, clearedGround(profile, samples.map(item => item.atM)), profile.legs, 40_000, 10, least);
  expect(chartGround(profile).at(-1)).toEqual({ atM: 40_000, m: 600 });
  expect(least).toEqual(approach
    ? { atM: approach.fromM, groundM: approach.m, clearanceM: -20, drawn: true }
    : { atM: 26_000, groundM: 2430, clearanceM: -10, drawn: true });
  for (const units of ['metric', 'imperial'] as const) {
    const svg = routeSectionSvg({
      width: 390, height: 300, lengthM: 40_000, system: units, southern: false, crux: least,
      columns: samples.map((item, i) => ({ ...values[i]!, atM: item.atM, groundM: ground[item.atM / 500]! })),
      ground: chartGround(profile), turnpoints: [{ atM: 0, time: '13:00' }, { atM: 40_000, time: '14:06' }]
    });
    // The head's figure and the chart's crux label agree.
    const figure = verdictBadge(verdict!, units).figure;
    expect(figure).toBe(units === 'metric' ? '−50 m' : '−100 ft');
    expect(svg.match(/class="route-section-crux-label">([^<]*)</)![1]).toBe(figure);
    // The mark runs from the drawn ground to the drawn ceiling line at its place.
    const line = (name: string) => [...svg.match(new RegExp(`d="([^"]*)" class="${name}"`))![1]!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);
    const yAt = (path: (readonly [number, number])[], x: number) => { const hi = path.findIndex(point => point[0] >= x), a = path[hi - 1]!, b = path[hi]!; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); };
    const [, x, crest, top] = svg.match(/data-below=""><path d="M[\d.]+ [\d.]+H[\d.]+L([\d.]+) [\d.]+ZM[\d.]+ ([\d.]+)V([\d.]+)/)!.map(Number);
    expect(crest).toBeCloseTo(yAt(line('route-section-ground').slice(1), x!), 1);
    expect(top).toBeCloseTo(yAt(line('wg-tol-core'), x!), 1);
  }
});

it('steps the profile height from the grip: tap folds and restores, a drag steps one or two, arrows step one', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const sheet = vi.fn(), actions = { hint: vi.fn(), sheet } as unknown as RouteActions;
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  const show = (at: 'peek' | 'half' | 'full') => {
    render(<RouteStrip
      points={points} profile={profile} verdict={null} current taskBlocked={false} loading={false} speedKmh={25} units="metric"
      theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet={at}
      selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }} hourConditions={[{ condition: 'good', hazard: false }]} hoursStale={false} actions={actions}
    />, host);
    sheet.mockClear();
    return host.querySelector<HTMLElement>('.route-grip')!;
  };
  const drag = (grip: HTMLElement, dy: number) => {
    const strip = host.querySelector<HTMLElement>('#route-strip')!;
    strip.setPointerCapture = () => {};
    strip.releasePointerCapture = () => {};
    const fire = (type: string, clientY: number) => { const event = new win.Event(type, { bubbles: true }); Object.assign(event, { clientX: 0, clientY, pointerId: 1, isPrimary: true, button: 0 }); grip.dispatchEvent(event as unknown as Event); };
    // Simulate a live drag with pointermove when past slop, then release (and click only if tap).
    fire('pointerdown', 400);
    if (Math.abs(dy) >= 8) fire('pointermove', 400 + dy);
    fire('pointerup', 400 + dy);
    if (Math.abs(dy) < 8) fire('click', 400 + dy);
  };
  const key = (grip: HTMLElement, name: string) => { const event = new win.Event('keydown', { bubbles: true }); Object.assign(event, { key: name }); grip.dispatchEvent(event as unknown as Event); };
  try {
    let grip = show('half');
    expect(grip.getAttribute('aria-label')).toBe('Profile height: small');
    drag(grip, 3);
    expect(sheet).toHaveBeenLastCalledWith('peek');
    grip = show('peek');
    drag(grip, 0);
    expect(sheet).toHaveBeenLastCalledWith('half');
    drag(grip, -40);
    expect(sheet).toHaveBeenLastCalledWith('half');
    drag(grip, -200);
    expect(sheet).toHaveBeenLastCalledWith('full');
    drag(grip, 60);
    expect(sheet).toHaveBeenCalledTimes(3);
    grip = show('full');
    drag(grip, 200);
    expect(sheet).toHaveBeenLastCalledWith('peek');
    key(grip, 'ArrowDown');
    expect(sheet).toHaveBeenLastCalledWith('half');
    key(grip, 'ArrowUp');
    expect(sheet).toHaveBeenCalledTimes(2);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('marks an arrival timed over a long stretch without forecast, and offers a retry after a failed read', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.9 }], length = 100_187;
  const samples = [0, 25_000, 50_000, 75_000, 100_187].map((atM, i) => ({ atM, lat: 0, lon: atM / 111_320, leg: 0, etaMs: Date.parse('2026-12-08T13:00:00Z') + i * 2_500_000, frame: i < 3 ? 'f13' : null }));
  const values = samples.map(sample => sample.frame ? { ...routeSampleValues({ layers: {} }), windMps: 3, windFromDeg: 270 } : null);
  const profile: RouteProfile = {
    points, cumulative: [0, length], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples, values, groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  const draw = (failed: 'forecast' | 'terrain' | null, shown = profile) => renderToString(<RouteStrip
    points={shown.points} profile={shown} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current
    taskBlocked={false} loading={false} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f13"
    hours={{ day: '2026-12-08', days: [], hours: [] }} hourConditions={null} hoursStale={false} actions={{} as RouteActions} failed={failed}
  />);
  // The last 37.6 km (from halfway to the fourth sample) are past the run: ≈, with the distance in the title only.
  const rough = draw(null);
  expect(rough).toContain('≈15:47');
  expect(rough).toContain('no forecast for 37.6 km');
  expect(rough).toContain('about 15:47');
  expect(rough).not.toContain('route-retry');
  // Under 5 % of the route: no mark.
  const known = { ...profile, samples: samples.map(sample => ({ ...sample, frame: 'f13' })), values: samples.map(() => ({ ...routeSampleValues({ layers: {} }), windMps: 3, windFromDeg: 270 })) };
  expect(draw(null, known)).not.toContain('≈');
  expect(draw(null, { ...profile, unforecastM: 0 })).not.toContain('≈');
  const short = { ...known, points: [points[0]!, { lat: 0, lon: 30_100 / 111_195 }], cumulative: [0, 30_100] };
  expect(draw(null, { ...short, unforecastM: 2910 })).toMatch(/no forecast for 2.9 km.*≈/s);
  expect(draw(null, { ...short, unforecastM: 16_000 })).toMatch(/→ —/);
  // A route of `km` sampled each kilometre, its last `gapKm` past the run: 2 km, or 5 % up to 10 km, marks it
  // rough, and past half of it there is no arrival.
  const gap = (km: number, gapKm: number) => {
    const at = Array.from({ length: km + 1 }, (_, i) => i * 1000);
    const spaced = at.map((atM, i) => ({ atM, lat: 0, lon: atM / 111_320, leg: 0, etaMs: profile.startMs + i * 100_000, frame: atM < (km - gapKm) * 1000 ? 'f13' : null }));
    return draw(null, { ...profile, points: [{ lat: 0, lon: 0 }, { lat: 0, lon: km * 1000 / 111_320 }], cumulative: [0, km * 1000], samples: spaced, values: spaced.map(sample => sample.frame ? values[0]! : null) });
  };
  expect(gap(100, 3)).not.toContain('≈');
  expect(gap(100, 6)).toContain('≈');
  expect(gap(30, 1)).not.toContain('≈');
  expect(gap(30, 2)).toContain('≈');
  expect(gap(300, 9)).not.toContain('≈');
  expect(gap(300, 11)).toContain('≈');
  expect(gap(100, 60)).toMatch(/→ —/);
  expect(gap(100, 60)).toMatch(/no forecast for 60\.\d km of it/);
  // A forecast that failed has no arrival; terrain that failed keeps it. Both offer the retry.
  expect(draw('forecast')).toContain("Forecast didn't load: retry");
  expect(draw('forecast')).toMatch(/→ —/);
  // …and in place of the verdict, which a failed read does not have.
  expect(draw('forecast')).not.toContain('route-verdict');
  expect(draw('terrain')).toContain('route-verdict');
  expect(draw('terrain')).toContain('Incomplete');
  expect(draw('terrain')).toContain("Terrain didn't load: retry");
  expect(draw('terrain')).toContain('≈15:47');
});

it('renders a 3h step cadence cue when spanning 3-hourly frames and omits it on hourly-only or stale routes', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-09T12:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  const draw = (stepHours?: number, current = true) => renderToString(<RouteStrip
    points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current={current}
    taskBlocked={false} loading={false} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f036"
    hours={{ day: '2026-12-09', days: [], hours: [] }} hourConditions={null} hoursStale={false} stepHours={stepHours} actions={{} as RouteActions}
  />);
  expect(draw(3)).toContain('class="route-step"');
  expect(draw(3)).toContain('3h step');
  expect(draw(1)).not.toContain('route-step');
  expect(draw(undefined)).not.toContain('route-step');
  expect(draw(3, false)).not.toContain('route-step');
});

it('shows an explicit route-start timezone badge and warns on UTC fallback', () => {
  const points = [{ lat: 46.41, lon: 8.13 }, { lat: 46.55, lon: 8.35 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  };
  const draw = (timeZone: string, timeZoneFallback = false) => renderToString(<RouteStrip
    points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current
    taskBlocked={false} loading={false} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone={timeZone} timeZoneFallback={timeZoneFallback} drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f13"
    hours={{ day: '2026-12-08', days: [], hours: [] }} hourConditions={null} hoursStale={false} actions={{} as RouteActions}
  />);
  const zurich = draw('America/Denver', false);
  expect(zurich).toContain('class="route-tz"');
  expect(zurich).toContain('MST');
  expect(zurich).toContain('Route start time zone (America/Denver)');
  expect(zurich).not.toContain('data-fallback');

  const fallback = draw('UTC', true);
  expect(fallback).toContain('class="route-tz" data-fallback');
  expect(fallback).toContain('UTC');
  expect(fallback).toContain('Timezone unavailable — showing UTC');
  expect(fallback).toContain('(UTC fallback)');
});

it('shows a blocking headwind after retiming in the summary, map, profile and hour chip', async () => {
  const HOUR = 3_600_000;
  const points = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8395, lon: 44.7 }, { lat: 40.3, lon: 44.7 }];
  const cumulative = cumulativeM(points), length = cumulative.at(-1)!;
  const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
  const startMs = Date.parse('2026-10-30T06:30:00.000Z'); // 10:30 AMT (Asia/Yerevan, UTC+4)
  const frames: RouteFrame[] = Array.from({ length: 12 }, (_, i) => {
    const h = i + 6;
    return { id: `f${String(h).padStart(3, '0')}`, validMs: cycleMs + h * HOUR };
  });
  const baseSample = { ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM: 2200, climbMps: 2, wStarMps: 2.5 };
  const sampleValue = (frame: string | null) => {
    if (!frame) return null;
    const h = Number(frame.slice(1));
    const windMps = h <= 9 ? 0.1 : h <= 12 ? 1 : h === 13 ? 4 : 5;
    return { ...baseSample, windFromDeg: 180, windMps };
  };

  const buildProfile = async (speedKmh: number) => {
    const speedMps = speedKmh / 3.6;
    const plan = { startMs, speedMps, minSpacingM: 3000, perFrame: 40, frames };
    const still = planSamples(points, plan), stillValues = still.map(s => sampleValue(s.frame));
    const final = await integrateRoute(
      points, plan, { samples: still, values: stillValues },
      async moved => moved.map(s => sampleValue(s.frame))
    );
    const groundAt = [0, length], ground = new Float32Array([500, 500]);
    const profile: RouteProfile = {
      points, cumulative, startMs, speedMps, buildId: 'b', ...final,
      groundAt, ground, groundLow: ground, groundMid: ground, turnpointGround: [500, 500, 500]
    };
    const cleared = clearedGround(profile, profile.samples.map(s => s.atM));
    const verdict = routeVerdict(profile.samples, profile.values, cleared, profile.legs, length, speedMps, crux(profile, profile.samples, profile.values));
    return { profile, verdict, cleared };
  };

  const { profile, verdict, cleared } = await buildProfile(20);
  expect(profile.blockedAtM).not.toBeNull();
  expect(verdict).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-5, 3) });

  // 1. Summary head suppresses 18:13 arrival (-> —) and renders the headwind badge.
  const html = renderToString(<RouteStrip
    points={points} profile={profile} verdict={verdict} current taskBlocked={false} loading={false} speedKmh={20} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="Asia/Yerevan" drawing={false} adding={false} canUndo={false} sheet="peek"
    selectedFrame="f006" hours={{ day: '2026-10-30', days: [], hours: [{ frame: 'f006', hour: 10, minute: 0 }] }}
    hourConditions={[{ condition: 'low', hazard: false }]} hoursStale={false} actions={{} as RouteActions}
  />);
  expect(html).toContain('10:30 → —');
  expect(html).not.toContain('18:13');
  expect(html).toContain('Headwind 18 km/h on leg 2');
  expect(html).toContain('−18');

  // 2. The profile marks the cutoff itself as unreached. The upstream turnpoint keeps its clock.
  // Wind barbs stop before the cutoff and the goal clock reads —.
  expect(blockedAlong(profile)).toBe(profile.blockedAtM);
  expect(blockedInclusive(profile)).toBe(true);
  const tpClocks = points.map((_, i) => clockText(turnpointEtaMs(profile, i), 'Asia/Yerevan', startMs));
  expect(tpClocks[0]).toBe('10:30');
  expect(tpClocks[1]).not.toBe('—');
  expect(tpClocks[2]).toBe('—');
  const sectionInput = {
    width: 720, height: 260, lengthM: length, system: 'metric' as const, southern: false,
    unreachedAtM: blockedAlong(profile), unreachedInclusive: blockedInclusive(profile),
    columns: profile.samples.map((s, i) => ({
      ...(profile.values[i] ?? profile.unreached?.[i] ?? baseSample), atM: s.atM, groundM: 500,
      ...(Number.isFinite(s.etaMs) ? { time: clockText(s.etaMs, 'Asia/Yerevan', startMs) } : {})
    })),
    ground: [{ atM: 0, m: 500 }, { atM: length, m: 500 }],
    turnpoints: points.map((_, i) => ({ atM: cumulative[i]!, time: tpClocks[i]! }))
  };
  const svg = routeSectionSvg(sectionInput);
  expect(svg).not.toContain('18:13');
  expect(svg).toContain(tpClocks[1]!);
  const blockedX = routeSectionLayout(sectionInput).x(profile.blockedAtM!);
  const barbXs = [...svg.matchAll(/translate\(([\d.]+) [^)]*\)" class="wg-barb-native/g)].map(([, at]) => Number(at));
  expect(barbXs.length).toBeGreaterThan(0);
  expect(barbXs.every(x => x < blockedX)).toBe(true);
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  try {
    const host = document.createElement('div');
    const cursor = mountRouteSection(host, sectionInput);
    expect(cursor.describe(cursor.near({ atM: profile.blockedAtM!, heightM: 1200, snap: null })!)).toMatch(/^Not reached, /);
    expect(cursor.describe(cursor.near({ atM: 0, heightM: 1200, snap: null })!)).toMatch(/^10:30, /);
  } finally {
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }

  // 2b. If wind blocks progress at the goal, its lift and ground temperature stay blank.
  const goalOnlyProfile: RouteProfile = {
    ...profile,
    blockedAtM: length,
    samples: profile.samples.map((s, i) => i === profile.samples.length - 1 ? { ...s, etaMs: Infinity, frame: null } : { ...s, etaMs: startMs + i * 300_000, frame: 'f013' }),
    values: profile.samples.map((_, i) => i === profile.samples.length - 1 ? null : { ...baseSample, wStarMps: 2.5, surfaceTempC: 22 }),
    unreached: profile.samples.map((_, i) => i === profile.samples.length - 1 ? { ...baseSample, wStarMps: 3.4, surfaceTempC: 28, windFromDeg: 180, windMps: 5 } : null)
  };
  expect(blockedAlong(goalOnlyProfile)).toBe(length);
  expect(blockedInclusive(goalOnlyProfile)).toBe(true);
  expect(clockText(turnpointEtaMs(goalOnlyProfile, 2), 'Asia/Yerevan', startMs)).toBe('—');
  const goalSvg = routeSectionSvg({
    width: 720, height: 260, lengthM: length, system: 'metric', southern: false,
    unreachedAtM: blockedAlong(goalOnlyProfile), unreachedInclusive: blockedInclusive(goalOnlyProfile),
    columns: goalOnlyProfile.samples.map((s, i) => ({
      ...(goalOnlyProfile.values[i] ?? goalOnlyProfile.unreached?.[i] ?? baseSample), atM: s.atM, groundM: 500,
      ...(Number.isFinite(s.etaMs) ? { time: clockText(s.etaMs, 'Asia/Yerevan', startMs) } : {})
    })),
    ground: [{ atM: 0, m: 500 }, { atM: length, m: 500 }],
    turnpoints: points.map((_, i) => ({ atM: cumulative[i]!, time: clockText(turnpointEtaMs(goalOnlyProfile, i), 'Asia/Yerevan', startMs) }))
  });
  const goalLifts = [...goalSvg.matchAll(/text-anchor="middle" class="wg-lift"[^>]*>([^<]*)</g)].map(([, lift]) => lift);
  expect(goalLifts.at(-1)).toBe('—');
  expect(goalSvg).not.toContain('>28°<');

  // 3. Map line: climb runs and wind barbs stop before blockedAtM.
  const met = profile.values.map((v, i) => condition(v, cleared[i]!));
  const climbRuns = conditionRuns(profile.samples, met.map((k, i) => k === 'none' && !profile.values[i]?.covered ? 'none' : k), length);
  expect(climbRuns.at(-1)?.[2]).toBe('none');
  expect(profile.samples.every((s, i) => s.atM < profile.blockedAtM! || profile.values[i] === null)).toBe(true);

  // 4. ownHour rates the profile's own start hour as 'low' when blocked mid-leg.
  expect(ownHour({ condition: 'good', hazard: false }, verdict, profile.legSpeedMps.includes(null) || profile.blockedAtM != null))
    .toEqual({ condition: 'low', hazard: false });

  // 5. Airspeed edit 20 -> 25 km/h restores arrival cleanly in summary head and profile strip.
  const faster = await buildProfile(25);
  expect(faster.profile.blockedAtM).toBeNull();
  const fasterHtml = renderToString(<RouteStrip
    points={points} profile={faster.profile} verdict={faster.verdict} current taskBlocked={false} loading={false} speedKmh={25} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="Asia/Yerevan" drawing={false} adding={false} canUndo={false} sheet="peek"
    selectedFrame="f006" hours={{ day: '2026-10-30', days: [], hours: [{ frame: 'f006', hour: 10, minute: 0 }] }}
    hourConditions={[{ condition: 'good', hazard: false }]} hoursStale={false} actions={{} as RouteActions}
  />);
  expect(fasterHtml).not.toContain('10:30 → —');
  expect(clockText(turnpointEtaMs(faster.profile, 2), 'Asia/Yerevan', startMs)).not.toBe('—');
});

it('leaves hour chips unpressed when selectedFrame is null for an off-frame departure minute', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const makeProfile = (iso: string): RouteProfile => ({
    points, cumulative: [0, 10000], startMs: Date.parse(iso), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), groundLow: new Float32Array(), groundMid: new Float32Array(), turnpointGround: []
  });
  const hours = { day: '2026-07-11', days: [{ key: '2026-07-11', weekday: 6, frame: 'f006' }], hours: [{ frame: 'f006', hour: 10, minute: 0 }, { frame: 'f007', hour: 11, minute: 0 }] };
  const draw = (iso: string, selectedFrame: string | null) => renderToString(<RouteStrip
    points={points} profile={makeProfile(iso)} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current
    taskBlocked={false} loading={false} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half" selectedFrame={selectedFrame}
    hours={hours} hourConditions={[{ condition: 'good', hazard: false }, { condition: 'good', hazard: false }]} hoursStale={false} actions={{} as RouteActions}
  />);
  const offChip = draw('2026-07-11T10:30:00Z', null);
  expect(offChip).toContain('10:30 → ');
  expect(offChip).toContain('class="route-hour-chip" aria-pressed="false"');
  expect(offChip).not.toContain('class="route-hour-chip" aria-pressed="true"');

  const onChip = draw('2026-07-11T10:00:00Z', 'f006');
  expect(onChip).toContain('10:00 → ');
  expect(onChip).toContain('class="route-hour-chip" aria-pressed="true"');
});

it('flags an out-of-horizon departure and offers an explicit dated action without showing shifted forecast times', () => {
  const points = [{ lat: 46.41, lon: 8.13 }, { lat: 46.55, lon: 8.35 }];
  const askedMs = Date.parse('2026-04-03T09:00:00Z'); // Apr 3 11:00 CEST (Europe/Paris)
  const suggested = { frame: 'h33', ms: Date.parse('2026-03-31T09:00:00Z') }; // Mar 31 11:00 CEST
  const html = renderToString(<RouteStrip
    points={points} profile={null} verdict={null} current={false}
    taskBlocked={false} loading={false} speedKmh={25} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="Europe/Paris" drawing={false} adding={false} canUndo={false} sheet="half"
    selectedFrame={null} hours={{ day: null, days: [], hours: [] }} hourConditions={null} hoursStale
    outOfHorizon={{ askedMs, suggested }} actions={{} as RouteActions}
  />);
  expect(html).toContain('Apr 3');
  expect(html).toContain('Outside coverage');
  expect(html).toContain('Switch to Mar 31 11:00');
  expect(html).toContain('→ Mar 31 11:00');
  expect(html).not.toContain('route-times');
  expect(html).not.toContain('aria-busy="true"');

  // DST transition label (Sydney AEDT -> AEST) keeps the local clock time across the shift.
  const dstHtml = renderToString(<RouteStrip
    points={points} profile={null} verdict={null} current={false}
    taskBlocked={false} loading={false} speedKmh={25} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="Australia/Sydney" drawing={false} adding={false} canUndo={false} sheet="half"
    selectedFrame={null} hours={{ day: null, days: [], hours: [] }} hourConditions={null} hoursStale
    outOfHorizon={{ askedMs: Date.parse('2026-04-03T00:00:00Z'), suggested: { frame: 'h13', ms: Date.parse('2026-04-06T01:00:00Z') } }}
    actions={{} as RouteActions}
  />);
  expect(dstHtml).toContain('Apr 3 11:00');
  expect(dstHtml).toContain('Switch to Apr 6 11:00');

  // Clicking either dated switch button confirms the shift with the exact suggested timestamp and frame.
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const actions = { shiftDeparture: vi.fn(), sheet: vi.fn() } as unknown as RouteActions;
  try {
    render(<RouteStrip
      points={points} profile={null} verdict={null} current={false}
      taskBlocked={false} loading={false} speedKmh={25} units="metric"
      theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="Europe/Paris" drawing={false} adding={false} canUndo={false} sheet="half"
      selectedFrame={null} hours={{ day: null, days: [], hours: [] }} hourConditions={null} hoursStale
      outOfHorizon={{ askedMs, suggested }} actions={actions}
    />, host);
    host.querySelector<HTMLButtonElement>('.route-shift')!.click();
    host.querySelector<HTMLButtonElement>('.route-ooh-action')!.click();
    expect(actions.shiftDeparture).toHaveBeenNthCalledWith(1, suggested.ms, suggested.frame);
    expect(actions.shiftDeparture).toHaveBeenNthCalledWith(2, suggested.ms, suggested.frame);
    expect(actions.sheet).not.toHaveBeenCalled();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('renders instability advisory cue and never unqualified good for zero-rain CAPE 900 J/kg storms-limited segment (#557)', () => {
  const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.6);
  const rating = finishStarRating(rateStarColumn({
    daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2800, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2800, surfaceLclM: 1800, mixedLayerLclM: 1800, saturatedLayerM: 0, thermalTopRhPercent: 60,
    surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 900, lowCloudPercent: 20
  }, model), 0, 0);
  expect(rating).toMatchObject({ status: 'valid', factor: 'storms' });

  const cell = (value: number) => ({ value, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const sampleVal = routeSampleValues({ layers: {
    'usable-lift-msl': cell(2600), 'usable-lift-agl': cell(2100), 'thermal-velocity': cell(wStar),
    'precip-rate': cell(0), 'star-rating': cell(rating.stars!), 'star-rating-reason': cell(starReasonCode(rating)!)
  } });
  expect(sampleVal).toMatchObject({ covered: true, hazard: null, precipMmHr: 0, advisories: ['unstable', 'storm-risk'] });
  expect(condition(sampleVal, 500)).toBe('unstable');

  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const samples = [
    { atM: 0, lat: 0, lon: 0, leg: 0, etaMs: Date.parse('2026-12-08T13:00:00Z'), frame: 'f13' },
    { atM: 10_000, lat: 0, lon: 0.1, leg: 0, etaMs: Date.parse('2026-12-08T13:16:00Z'), frame: 'f13' }
  ];
  const values = [sampleVal, sampleVal];
  const profile: RouteProfile = {
    points, cumulative: [0, 10_000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples, values,
    groundAt: [0, 10_000], ground: new Float32Array([500, 500]), groundLow: new Float32Array([500, 500]), groundMid: new Float32Array([500, 500]), turnpointGround: [500, 500]
  };
  const v = routeVerdict(samples, values, [500, 500], profile.legs, 10_000, 10, crux(profile, samples, values));
  expect(v).toEqual({ kind: 'unstable', advisory: 'storm-risk' });
  const computed = hourCondition(values, [500, 500]);
  expect(computed).toEqual({ condition: 'unstable', hazard: false });
  const own = ownHour(computed, v, false);
  expect(own).toEqual({ condition: 'unstable', hazard: false });

  const html = renderToString(<RouteStrip
    points={points} profile={profile} verdict={v} current taskBlocked={false} loading={false} speedKmh={36} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half"
    selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }}
    hourConditions={[own]} hoursStale={false} actions={{} as RouteActions}
  />);
  expect(html).not.toContain('data-tone="good"');
  expect(html).not.toContain('data-tone="hazard"');
  expect(html).toContain('data-condition="unstable"');
  expect(html).not.toContain('data-condition="good"');
  expect(html).not.toContain('data-hazard=""');
  expect(html).toContain('Start 13:00, unstable air');
});

it('withholds the green offline check when route blocks are missing and shows it once complete', () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  const points = [{ lat: 46.41, lon: 8.13 }, { lat: 46.55, lon: 8.35 }];
  const completePack: Pack = {
    id: 'route',
    name: 'Route',
    bounds: [8, 46, 9, 47],
    detail: [],
    line: points,
    createdAt: now - 60_000,
    whole: true,
    airspaceTag: AIRSPACE_TAG,
    siteVersion: SITE_TILES.version,
    builds: [{ model: 'gfs', buildId: 'gfs-1', cycle: '2026-12-08T06:00:00.000Z', throughMs: now + 86_400_000, held: true, heldAt: now - 60_000 }]
  };
  const missingRoutePack: Pack = {
    ...completePack,
    whole: false,
    builds: [{ ...completePack.builds[0]!, missing: { route: ['0,0@0'] } }]
  };
  const statusFor = (pack: Pack) => packWhole(pack, AIRSPACE_TAG, now, servedBuilds([pack], now)) ? 'whole' as const : 'stopped' as const;
  const renderOffline = (pack: Pack) => renderToString(<RouteStrip
    points={points} profile={null} verdict={null} current={false}
    taskBlocked={false} loading={false} speedKmh={25} units="metric"
    theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek"
    selectedFrame={null} hours={{ day: null, days: [], hours: [] }} hourConditions={null} hoursStale={false}
    offlineSupported offline packable offlinePack={{ status: statusFor(pack) }}
    actions={{} as RouteActions}
  />);

  const incompleteHtml = renderOffline(missingRoutePack);
  expect(statusFor(missingRoutePack)).toBe('stopped');
  expect(incompleteHtml).not.toContain('data-status="whole"');
  expect(incompleteHtml).not.toContain('aria-label="Downloaded"');
  expect(incompleteHtml).toContain('data-status="stopped"');
  expect(incompleteHtml).toContain('Retry offline download');

  const completeHtml = renderOffline(completePack);
  expect(statusFor(completePack)).toBe('whole');
  expect(completeHtml).toContain('data-status="whole"');
  expect(completeHtml).toContain('aria-label="Downloaded"');
  expect(completeHtml).not.toContain('Retry offline download');
});

it('discloses missing offline route days tersely instead of a misleading load-failure retry (#1692)', () => {
  const points = [{ lat: 46.2, lon: 7.5 }, { lat: 46.5, lon: 8.1 }];
  const emptyProfile: RouteProfile = {
    points,
    cumulative: [0, 55_000],
    startMs: Date.parse('2026-12-30T11:00:00Z'),
    speedMps: 10,
    buildId: 'ch2-12z',
    legSpeedMps: [10],
    legs: [],
    samples: [{ atM: 0, lat: 46.2, lon: 7.5, leg: 0, etaMs: Date.parse('2026-12-30T11:00:00Z'), frame: 'f048' }],
    values: [null],
    groundAt: [0, 55_000],
    ground: new Float32Array([1000, 1200]),
    groundLow: new Float32Array([1000, 1200]),
    groundMid: new Float32Array([1000, 1200]),
    turnpointGround: [1000, 1200]
  };
  const draw = (extra: { fromDevice?: boolean; offlineRouteDays?: number | null }) =>
    renderToString(<RouteStrip
      points={points} profile={emptyProfile} verdict={null} current taskBlocked={false} loading={false}
      speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!}
      airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half"
      selectedFrame="f048" hours={{ day: '2026-12-30', days: [], hours: [] }} hourConditions={null}
      hoursStale={false} failed="forecast" actions={{} as RouteActions} {...extra}
    />);

  // Offline past a held pack's 1-day route horizon: honest terse label, no misleading retry wording.
  const cappedOffline = draw({ fromDevice: true, offlineRouteDays: 1 });
  expect(cappedOffline).toContain('Offline · Route 1 d');
  expect(cappedOffline).toContain('route-ooh-label');
  expect(cappedOffline).not.toContain("Forecast didn't load: retry");

  // Offline with 0 route days held or outside any held pack: terse "Not stored offline" (never "Route 0 d").
  for (const offlineRouteDays of [0, null] as const) {
    const unstoredOffline = draw({ fromDevice: true, offlineRouteDays });
    expect(unstoredOffline).toContain('Not stored offline');
    expect(unstoredOffline).not.toContain('Route 0 d');
    expect(unstoredOffline).not.toContain("Forecast didn't load: retry");
  }
});

it('renders warn-tier rain and wind/gust star-cap advisories with cockpit badges while keeping direct hazards red (#697)', () => {
  const instantModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const hourlyModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 1, lowCloudTopHpa: 642 };
  const wStar = thermalVelocityForNetClimb(2.6);
  const baseColumn = {
    daylight: true, terrainM: 350, reliefM: 0, ridgeM: 350, thermalTopM: 2200, thermalVelocityMps: wStar,
    effectiveCloudLimitM: 2200, surfaceLclM: 2100, mixedLayerLclM: 2600, saturatedLayerM: 0, thermalTopRhPercent: 55,
    surfacePressureHpa: 970, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
    nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 10
  };
  const cell = (value: number | null, status: 'valid' | 'hazard' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
  const toSample = (rating: ReturnType<typeof finishStarRating>, liftMslM = 1254, precipMmHr = 0) => routeSampleValues({ layers: {
    'usable-lift-msl': cell(liftMslM), 'usable-lift-agl': cell(liftMslM - 350), 'thermal-velocity': cell(wStar),
    'precip-rate': cell(precipMmHr),
    'star-rating': cell(rating.status === 'hazard' ? null : rating.stars, rating.status === 'hazard' ? 'hazard' : 'valid'),
    'star-rating-reason': cell(starReasonCode(rating)!)
  } });

  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const samples = [
    { atM: 0, lat: 0, lon: 0, leg: 0, etaMs: Date.parse('2026-12-08T13:00:00Z'), frame: 'f13' },
    { atM: 10_000, lat: 0, lon: 0.1, leg: 0, etaMs: Date.parse('2026-12-08T13:16:00Z'), frame: 'f13' }
  ];
  const renderCase = (sampleVal: ReturnType<typeof routeSampleValues>) => {
    const values = [sampleVal, sampleVal];
    const profile: RouteProfile = {
      points, cumulative: [0, 10_000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
      legSpeedMps: [10], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples, values,
      groundAt: [0, 10_000], ground: new Float32Array([350, 350]), groundLow: new Float32Array([350, 350]), groundMid: new Float32Array([350, 350]), turnpointGround: [350, 350]
    };
    const v = routeVerdict(samples, values, [350, 350], profile.legs, 10_000, 10, crux(profile, samples, values));
    const computed = hourCondition(values, [350, 350]);
    const own = ownHour(computed, v, false);
    const html = renderToString(<RouteStrip
      points={points} profile={profile} verdict={v} current taskBlocked={false} loading={false} speedKmh={36} units="metric"
      theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half"
      selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }}
      hourConditions={[own]} hoursStale={false} actions={{} as RouteActions}
    />);
    return { v, computed, own, html };
  };

  // 1. Low-cloud alone surfaces warn-tier Low cloud; adding 0.8 mm/h rain transitions monotonically to warn-tier Precip (never green Top 1,254 m).
  const lowCloud = renderCase(toSample(finishStarRating(rateStarColumn({ ...baseColumn, saturatedLayerM: 975, lowCloudPercent: 95 }, instantModel), 0, 0), 1254, 0));
  expect(lowCloud.v).toEqual({ kind: 'advisory', factor: 'low-cloud' });
  expect(lowCloud.own).toEqual({ condition: 'advisory', hazard: false });

  for (const rainRating of [
    finishStarRating(rateStarColumn(baseColumn, instantModel), 0.8, 0),
    finishStarRating(rateStarColumn({ ...baseColumn, saturatedLayerM: 975, lowCloudPercent: 95 }, instantModel), 0.8, 0)
  ]) {
    const out = renderCase(toSample(rainRating, 1254, 0.8));
    expect(out.v).toEqual({ kind: 'advisory', factor: 'rain' });
    expect(out.own).toEqual({ condition: 'advisory', hazard: false });
    expect(out.html).not.toContain('data-tone="good"');
    expect(out.html).not.toContain('Top of lift');
    expect(out.html).toContain('data-condition="advisory"');
    expect(out.html).toContain('Start 13:00, weather advisory');
  }

  // 2. 43 km/h instant gust (½★) and 37 km/h 1-hour gust (2★) produce warn-tier Gusts; 45 km/h gust and 1.1 mm/h rain stay red hazards.
  for (const gustRating of [
    finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 43 / 3.6 }, instantModel), 0, 0),
    finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 37 / 3.6 }, hourlyModel), 0, 0)
  ]) {
    const out = renderCase(toSample(gustRating, 2000, 0));
    expect(out.v).toEqual({ kind: 'advisory', factor: 'gusts' });
    expect(out.own).toEqual({ condition: 'advisory', hazard: false });
    expect(out.html).not.toContain('data-tone="good"');
  }

  const gust45 = renderCase(toSample(finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 45 / 3.6 }, instantModel), 0, 0), 2000, 0));
  expect(gust45.v).toEqual({ kind: 'advisory', factor: 'gusts' });

  const gust50 = renderCase(toSample(finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 50 / 3.6 }, instantModel), 0, 0), 2000, 0));
  expect(gust50.v).toEqual({ kind: 'hazard', factor: 'gusts' });

  const rain11 = renderCase(toSample(finishStarRating(rateStarColumn(baseColumn, instantModel), 1.1, 0), 2000, 1.1));
  expect(rain11.v).toEqual({ kind: 'hazard', factor: 'rain' });

  // 3. Sub-hazard wind-low / wind-aloft (<= 2★) render Low-level wind / Wind aloft with tone: 'warn'; spreading-out surfaces 'weak'.
  const windLow = renderCase(toSample({ status: 'valid', stars: 2, factor: 'wind-low', flags: 0, checks: 0 }, 2000, 0));
  expect(windLow.v).toEqual({ kind: 'advisory', factor: 'wind-low' });

  const windAloft = renderCase(toSample({ status: 'valid', stars: 2, factor: 'wind-aloft', flags: 0, checks: 0 }, 2000, 0));
  expect(windAloft.v).toEqual({ kind: 'advisory', factor: 'wind-aloft' });

  const spreadingOut = renderCase(toSample({ status: 'valid', stars: 2, factor: 'spreading-out', flags: 0, checks: 0 }, 2000, 0));
  expect(spreadingOut.v).toEqual({ kind: 'weak' });
  expect(spreadingOut.own).toEqual({ condition: 'weak', hazard: false });
});

it('surfaces parent conflict, keeps known child hazards across pack failures, and avoids clear badges on unchecked inputs (#862)', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10_000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples: [], values: [],
    groundAt: [0, 10_000], ground: new Float32Array([500, 500]), groundLow: new Float32Array([500, 500]), groundMid: new Float32Array([500, 500]), turnpointGround: [500, 500]
  };
  const renderStrip = (verdict: Verdict, failed: 'forecast' | 'terrain' | null = null) => {
    const chip = ownHour({ condition: 'good', hazard: false }, verdict, false);
    const html = renderToString(<RouteStrip
      points={points} profile={profile} verdict={verdict} current taskBlocked={false} loading={false} speedKmh={36} units="metric"
      theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half"
      selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }}
      hourConditions={[chip]} hoursStale={false} failed={failed} actions={{} as RouteActions}
    />);
    return { chip, html };
  };

  // 1. Parent gust warning suppresses affirmative good badge and "workable lift" chip.
  const parent = renderStrip({ kind: 'parent-hazard', model: 'RRFS', factor: 'gusts' });
  expect(parent.chip).toEqual({ condition: 'hazard', hazard: true });
  expect(parent.html).toContain('>RRFS</span>');
  expect(parent.html).not.toContain('data-tone="good"');
  expect(parent.html).not.toContain('workable lift');
  expect(parent.html).toContain('data-condition="hazard"');

  // 2. Known child storm survives an unrelated forecast pack failure alongside the retry button.
  const stormFailed = renderStrip({ kind: 'hazard', factor: 'storm' }, 'forecast');
  expect(stormFailed.html).toContain('class="route-verdict" data-tone="hazard" title="Storm"');
  expect(stormFailed.html).toContain('Storm');
  expect(stormFailed.html).toContain("Forecast didn't load: retry");
  // Parent hazard also survives a forecast pack failure.
  const parentFailed = renderStrip({ kind: 'parent-hazard', model: 'RRFS', factor: 'gusts' }, 'forecast');
  expect(parentFailed.html).toContain('class="route-verdict" data-tone="hazard" title="RRFS Gusts"');
  expect(parentFailed.html).toContain("Forecast didn't load: retry");

  // 3. Partial/unchecked hazard checks render a muted Incomplete badge and never claim good / "workable lift".
  const unchecked = renderStrip({ kind: 'unchecked', m: 2000 });
  expect(unchecked.chip).toEqual({ condition: 'none', hazard: false });
  expect(unchecked.html).not.toContain('data-tone="good"');
  expect(unchecked.html).not.toContain('workable lift');
  expect(unchecked.html).not.toContain('data-condition="good"');
});

it('draws dashed TOL, translucent stratus band and terse cursor tags for lowCloud (#576) and boundaryIncomplete (#869)', () => {
  const baseCol = {
    covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 1900, wStarMps: 2.2, climbMps: 1.8,
    cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: 2400, lclM: 2800,
    windFromDeg: 270, windMps: 4, hazard: null, advisories: [], surfaceTempC: 22, dewPointC: 10,
    cloudCoverPercent: 90, lowCloudPercent: 95, precipMmHr: 0, groundM: 500, time: '13:00'
  };
  const sectionInput = {
    width: 400, height: 180, lengthM: 10_000, system: 'metric' as const, southern: false,
    ground: [{ atM: 0, m: 500 }, { atM: 10_000, m: 500 }],
    turnpoints: [{ atM: 0, time: '13:00' }, { atM: 10_000, time: '13:30' }],
    columns: [
      { ...baseCol, atM: 0, lowCloud: true, boundaryIncomplete: true },
      { ...baseCol, atM: 5000, lowCloud: true },
      { ...baseCol, atM: 10_000, lowCloud: false }
    ]
  };
  const svg = routeSectionSvg(sectionInput);
  expect(svg).toContain('class="route-section-low-cloud"');
  expect(svg).toContain('class="route-section-tol-low-cloud"');

  const win = new Window();
  const host = win.document.createElement('div');
  const cursor = mountRouteSection(host as unknown as HTMLElement, sectionInput);
  const pick0 = cursor.near({ atM: 0, heightM: 1500, snap: null })!;
  expect(cursor.describe(pick0)).toContain('Low cloud · Base ?');
  expect(cursor.describe(pick0)).toContain('Grid edge · < 15 km');
  const pick2 = cursor.near({ atM: 10_000, heightM: 1500, snap: null })!;
  expect(cursor.describe(pick2)).not.toContain('Low cloud · Base ?');
  expect(cursor.describe(pick2)).not.toContain('Grid edge · < 15 km');
  win.close();
});

it('renders sensitivity strip and ±15m stepping inside #route-profile, suppresses minute ETAs on stepHours > 1, and previews crux on tap', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const startMs = Date.parse('2026-12-08T12:00:00Z');
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.45 }];
  const length = cumulativeM(points).at(-1)!;
  const profile: RouteProfile = {
    points, cumulative: [0, length], startMs, speedMps: 25 / 3.6, speedMode: 'air', buildId: 'b',
    legSpeedMps: [25 / 3.6], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples: [], values: [],
    groundAt: [0, length], ground: Float32Array.of(500, 500), groundLow: Float32Array.of(500, 500), groundMid: Float32Array.of(500, 500), turnpointGround: [500, 500]
  };
  const delay30: Extract<SensitivityScenario, { available: true }> = {
    id: 'delay30', available: true, verdict: { kind: 'headwind', leg: 0, mps: -6 },
    startMs: startMs + 30 * 60_000, arrivalMs: startMs + 150 * 60_000 + 17 * 60_000,
    focusAtM: 25_000, focusFrame: 'h2', limitingLeg: 0, unforecastM: 0, blocked: false, speedMode: 'air'
  };
  const scenarios: SensitivityScenario[] = [
    delay30,
    { id: 'delay60', available: false },
    {
      id: 'slower', available: true, verdict: { kind: 'low', clearanceM: 120 },
      startMs, arrivalMs: startMs + 150 * 60_000,
      focusAtM: 18_000, focusFrame: 'h1', limitingLeg: 0, unforecastM: length * 0.6, blocked: false, stepHours: 3, speedMode: 'air'
    }
  ];
  const actions = { stepStart: vi.fn(), scrub: vi.fn(), speedMode: vi.fn() } as unknown as RouteActions;
  const drawStrip = (overrides: Partial<Parameters<typeof RouteStrip>[0]> = {}) => act(() => {
    render(<RouteStrip
      points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2200, cloudBase: false }} current taskBlocked={false} loading={false}
      speedKmh={25} speedMode="air" units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="UTC" drawing={false} adding={false} firstRun canUndo={false} sheet="half" selectedFrame="f12"
      hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f12', hour: 12, minute: 0 }] }} hourConditions={[{ condition: 'good', hazard: false }]}
      hoursStale={false} sensitivity={scenarios} canStepEarlier canStepLater actions={actions}
      {...overrides}
    />, host);
  });
  try {
    drawStrip();

    // Sensitivity strip lives inside #route-profile, never in .route-summary.
    expect(host.querySelector('.route-summary .route-sensitivity')).toBeNull();
    expect(host.querySelector('#route-profile .route-sens-row > .route-pop-label')?.textContent).toBe('Preview');

    // First-run highlights + Add tool.
    expect(host.querySelector('[aria-label="Add turnpoints"]')?.hasAttribute('data-highlight')).toBe(true);

    // ±15m buttons step start time.
    host.querySelector<HTMLButtonElement>('[aria-label="15 minutes earlier"]')!.click();
    host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')!.click();
    expect(actions.stepStart).toHaveBeenNthCalledWith(1, -15);
    expect(actions.stepStart).toHaveBeenNthCalledWith(2, 15);

    // Unavailable scenario renders muted — pill, disabled.
    const d60 = host.querySelector<HTMLButtonElement>('[data-scenario="delay60"]')!;
    expect(d60.disabled).toBe(true);
    expect(d60.hasAttribute('data-unavailable')).toBe(true);
    expect(d60.textContent).toContain('—');

    // Tapping an available pill previews terse cockpit tokens (no "Headwind ... on leg 1" prose) and scrubs map cursor.
    const d30 = host.querySelector<HTMLButtonElement>('[data-scenario="delay30"]')!;
    act(() => { d30.click(); });
    expect(d30.getAttribute('aria-pressed')).toBe('true');
    expect(actions.scrub).toHaveBeenLastCalledWith(25_000, delay30.focusFrame);
    const preview = host.querySelector('.route-sensitivity > .route-sens-preview')!;
    expect(preview).not.toBeNull();
    expect(preview.textContent).toContain('Preview +30m');
    expect(actions.stepStart).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.route-pop > button .route-times')?.textContent).toBe('Start 12:00 UTC');
    expect(preview.textContent).toContain('Leg 1');
    expect(preview.textContent).toContain('−22');
    expect(preview.textContent).not.toContain('on leg');
    expect(preview.textContent).toContain('12:30 → 14:47');
    expect(host.querySelector('.route-sensitivity .route-pop-label')).toBeNull();
    act(() => { d30.click(); });
    expect(actions.scrub).toHaveBeenLastCalledWith(null);
    expect(host.querySelector('.route-sensitivity .route-pop-label')?.textContent).toBe('Preview');
    expect(actions.stepStart).toHaveBeenCalledTimes(2);
    act(() => { d30.click(); });

    // Async wind/parent updates (new profile object with same samples ref) preserve active preview.
    drawStrip({ profile: { ...profile, winds: [] } });
    expect(host.querySelector('.route-sens-preview')).not.toBeNull();

    // Collapsing to peek clears active preview and map cursor.
    drawStrip({ sheet: 'peek' });
    expect(actions.scrub).toHaveBeenLastCalledWith(null);
    expect(host.querySelector('.route-sens-preview')).toBeNull();

    // Unforecast > half route withholds ETA (—) in scenario preview, while stepHours > 1 suppresses minutes (≈HHh).
    drawStrip({ sheet: 'half' });
    const slowerBtn = host.querySelector<HTMLButtonElement>('[data-scenario="slower"]')!;
    act(() => { slowerBtn.click(); });
    expect(host.querySelector('.route-sens-preview-eta')?.textContent).toBe('12:00 → —');
    drawStrip({
      sheet: 'half',
      sensitivity: [{ ...delay30, stepHours: 3 }, scenarios[1]!, scenarios[2]!]
    });
    act(() => { host.querySelector<HTMLButtonElement>('[data-scenario="delay30"]')!.click(); });
    expect(host.querySelector('.route-sens-preview-eta')?.textContent).toBe('12:30 → ≈15h');

    // Changing profile.samples (route edit / departure / Air|Ground switch) clears preview and map cursor.
    drawStrip({ sheet: 'half', profile: { ...profile, samples: [] } });
    expect(actions.scrub).toHaveBeenLastCalledWith(null);
    expect(host.querySelector('.route-sens-preview')).toBeNull();

    // stepHours > 1 suppresses minute-precise ETAs in summary head and avoids duplicate ≈ across midnight in Ground mode.
    expect(coarseClockText(startMs + 2 * 3_600_000 + 16 * 60_000, 'UTC', startMs)).toBe('≈14h');
    // Non-whole-hour zones round in local time rather than UTC (13:59 IST -> ≈14h, 13:14 NPT -> ≈13h, 23:45 IST -> Wed ≈00h).
    expect(coarseClockText(Date.parse('2026-12-08T08:29:00Z'), 'Asia/Kolkata', Date.parse('2026-12-08T06:30:00Z'))).toBe('≈14h');
    expect(coarseClockText(Date.parse('2026-12-08T07:29:00Z'), 'Asia/Kathmandu', Date.parse('2026-12-08T06:15:00Z'))).toBe('≈13h');
    expect(coarseClockText(Date.parse('2026-12-08T18:15:00Z'), 'Asia/Kolkata', Date.parse('2026-12-08T06:30:00Z'))).toBe('Wed ≈00h');
    const lateStart = Date.parse('2026-12-08T22:00:00Z');
    const midnightGroundHtml = renderToString(<RouteStrip
      points={points} profile={{ ...profile, startMs: lateStart, speedMode: 'ground' }} verdict={{ kind: 'ceiling', m: 2200, cloudBase: false }} current taskBlocked={false} loading={false}
      speedKmh={25} speedMode="ground" units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="UTC" drawing={false} adding={false} firstRun={false} canUndo={false} sheet="half" selectedFrame="f22"
      hours={{ day: '2026-12-08', days: [], hours: [] }} hourConditions={null} hoursStale={false} stepHours={3} actions={actions}
    />);
    expect(midnightGroundHtml).toContain('≈00h–Wed 01h');
    expect(midnightGroundHtml).not.toContain('Wed ≈01h');
    expect(midnightGroundHtml).not.toContain('data-highlight');

    // Ground-average speed mode displays early/late arrival range and [Air | Ground] toggle.
    const groundHtml = renderToString(<RouteStrip
      points={points} profile={{ ...profile, speedMode: 'ground' }} verdict={{ kind: 'ceiling', m: 2200, cloudBase: false }} current taskBlocked={false} loading={false}
      speedKmh={25} speedMode="ground" units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half" selectedFrame="f12"
      hours={{ day: '2026-12-08', days: [], hours: [] }} hourConditions={null} hoursStale={false} actions={actions}
    />);
    expect(groundHtml).toContain('aria-label="Speed mode"');
    expect(groundHtml).toContain('>Air</button><button type="button" aria-pressed="true">Ground</button>');
    expect(groundHtml).toMatch(/13:40–14:30/);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('keeps the sensitivity row mounted with aria-busy and disabled controls while a re-read is pending (#938)', () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const startMs = Date.parse('2026-12-08T12:00:00Z');
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.45 }];
  const length = cumulativeM(points).at(-1)!;
  const profile: RouteProfile = {
    points, cumulative: [0, length], startMs, speedMps: 25 / 3.6, speedMode: 'air', buildId: 'b',
    legSpeedMps: [25 / 3.6], legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], samples: [], values: [],
    groundAt: [0, length], ground: Float32Array.of(500, 500), groundLow: Float32Array.of(500, 500), groundMid: Float32Array.of(500, 500), turnpointGround: [500, 500]
  };
  const scenarios: SensitivityScenario[] = [
    {
      id: 'delay30', available: true, verdict: { kind: 'headwind', leg: 0, mps: -6 },
      startMs: startMs + 30 * 60_000, arrivalMs: startMs + 150 * 60_000,
      focusAtM: 25_000, focusFrame: 'h2', limitingLeg: 0, unforecastM: 0, blocked: false, speedMode: 'air'
    },
    { id: 'delay60', available: false },
    {
      id: 'slower', available: true, verdict: { kind: 'ceiling', m: 2100, cloudBase: false },
      startMs, arrivalMs: startMs + 165 * 60_000,
      focusAtM: 18_000, focusFrame: 'h1', limitingLeg: 0, unforecastM: 0, blocked: false, speedMode: 'air'
    }
  ];
  const actions = { stepStart: vi.fn(), scrub: vi.fn() } as unknown as RouteActions;
  const drawStrip = (overrides: Partial<Parameters<typeof RouteStrip>[0]> = {}) => act(() => {
    render(<RouteStrip
      points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2200, cloudBase: false }} current taskBlocked={false} loading={false}
      speedKmh={25} speedMode="air" units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="half" selectedFrame="f12"
      hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f12', hour: 12, minute: 0 }] }} hourConditions={[{ condition: 'good', hazard: false }]}
      hoursStale={false} sensitivity={scenarios} canStepEarlier canStepLater actions={actions}
      {...overrides}
    />, host);
  });
  try {
    // 1. Fresh state: row mounted, not busy, controls enabled, pill preview opens as child of .route-sensitivity.
    drawStrip();
    const row = () => host.querySelector('.route-sensitivity');
    const earlier = () => host.querySelector<HTMLButtonElement>('[aria-label="15 minutes earlier"]');
    const later = () => host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]');
    const d30 = () => host.querySelector<HTMLButtonElement>('[data-scenario="delay30"]');
    expect(row()?.getAttribute('aria-busy')).toBeNull();
    expect(earlier()?.disabled).toBe(false);
    expect(later()?.disabled).toBe(false);
    act(() => { d30()!.click(); });
    expect(host.querySelector('.route-sensitivity > .route-sens-preview')).not.toBeNull();

    // 2. Re-read starts (current=false, sensitivity=null): row stays mounted, aria-busy="true", steps & pills disabled, verdicts and preview cleared.
    drawStrip({ current: false, loading: true, sensitivity: null });
    expect(row()).not.toBeNull();
    expect(row()?.getAttribute('aria-busy')).toBe('true');
    expect(earlier()?.disabled).toBe(true);
    expect(later()?.disabled).toBe(true);
    expect(d30()?.disabled).toBe(true);
    expect(row()?.querySelector('[data-tone]')).toBeNull();
    expect(d30()?.getAttribute('aria-label')).toContain('unavailable');
    expect(row()?.querySelector('.route-sens-val')).toBeNull();
    expect(host.querySelector('.route-sens-preview')).toBeNull();
    expect(actions.scrub).toHaveBeenLastCalledWith(null);

    // 3. Both speed debounce and pending columns keep the same disabled row.
    drawStrip({ current: false, loading: true, profile: null, sensitivity: null });
    expect(row()?.getAttribute('aria-busy')).toBe('true');
    expect(d30()?.disabled).toBe(true);
    drawStrip({ current: true, loading: true, profile: { ...profile, pending: new Set([0]) }, sensitivity: null });
    expect(row()).not.toBeNull();
    expect(row()?.getAttribute('aria-busy')).toBe('true');
    expect(earlier()?.disabled).toBe(true);
    expect(later()?.disabled).toBe(true);

    // 4. Wave mode still hides the row even with remembered scenarios.
    drawStrip({ current: false, loading: true, mode: 'wave', waveAvailable: true, wave: { build: null, frameId: 'f12', baseUrl: '' }, sensitivity: null });
    expect(row()).toBeNull();

    // 5. Returning to XC with fresh data clears aria-busy and re-enables controls.
    drawStrip({ current: true, mode: 'xc', sensitivity: scenarios });
    expect(row()?.getAttribute('aria-busy')).toBeNull();
    expect(earlier()?.disabled).toBe(false);
    expect(later()?.disabled).toBe(false);
    expect(d30()?.disabled).toBe(false);

    // 6. Changing route points (route switch / turnpoint edit) clears remembered scenarios even while loading.
    drawStrip({ points: [{ lat: 1, lon: 1 }, { lat: 1, lon: 1.45 }], current: false, loading: true, sensitivity: null });
    expect(row()).toBeNull();

    // 7. Re-establish fresh state, then a settled non-current state (e.g. failed fetch) clears aria-busy instead of sticking.
    drawStrip({ current: true, loading: false, sensitivity: scenarios });
    expect(row()).not.toBeNull();
    drawStrip({ current: false, loading: false, sensitivity: null });
    expect(row()).toBeNull();

    // 8. A departure outside coverage unmounts the row immediately.
    drawStrip({ current: true, loading: false, sensitivity: scenarios });
    expect(row()).not.toBeNull();
    drawStrip({ current: false, loading: true, profile: null, sensitivity: null,
      outOfHorizon: { askedMs: startMs - 86_400_000, suggested: { frame: 'f12', ms: startMs } } });
    expect(row()).toBeNull();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('shows expand chevron and unpressed Profile button when collapsed, and renders active Suggest progress indicators while searching', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const points = [{ lat: -44.9289, lon: 168.735 }, { lat: -44.8, lon: 168.9 }];
  const xc = (await import('./route-suggestions')).routeSuggestions;
  const onSheet = vi.fn(), onMode = vi.fn(), onSuggest = vi.fn();
  const actions = { sheet: onSheet, mode: onMode, suggestNow: onSuggest, polar: vi.fn(), scrub: vi.fn() } as unknown as RouteActions;
  const draw = (sheet: 'peek' | 'half', suggesting: boolean) => act(() => {
    render(<RouteStrip
      points={points} profile={null} verdict={null} current={false} taskBlocked={false} loading={false}
      speedKmh={39} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
      timeZone="Pacific/Auckland" drawing={false} adding={false} canUndo={false} sheet={sheet} selectedFrame="f01"
      hours={{ day: '2026-12-28', days: [], hours: [] }} hourConditions={null} hoursStale={false}
      suggesting={suggesting} xc={xc} estimate={null} actions={actions}
    />, host);
  });
  try {
    draw('peek', true);
    expect(host.querySelector('.route-stat > .route-chevron')).not.toBeNull();
    const profileBtn = host.querySelector<HTMLButtonElement>('.route-mode button')!;
    expect(profileBtn.textContent).toBe('Profile');
    expect(profileBtn.getAttribute('aria-pressed')).toBe('false');
    act(() => { profileBtn.click(); });
    expect(onMode).toHaveBeenCalledWith('xc');

    await waitFor(() => expect(host.querySelector('.route-suggest-bar')).not.toBeNull());
    const bar = host.querySelector('.route-suggest-bar')!;
    expect(bar.getAttribute('aria-busy')).toBe('true');
    expect(bar.querySelector('.route-progress[data-run]')).not.toBeNull();
    expect(bar.querySelector('.route-suggest-btn .xc-spin')).not.toBeNull();
    expect([...bar.querySelectorAll('.route-suggest-pill')].every(b => b.textContent?.includes('…'))).toBe(true);
    const menuSuggest = [...host.querySelectorAll<HTMLButtonElement>('.route-grid button')].find(b => b.title === 'Suggest XC route')!;
    expect(menuSuggest.textContent).toContain('Finding…');
    expect(menuSuggest.disabled).toBe(true);

    draw('half', false);
    expect(host.querySelector<HTMLButtonElement>('.route-mode button')!.getAttribute('aria-pressed')).toBe('true');
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('renders a terse Danger badge on suggested routes with dangerAirspace and omits it on clear routes (#1596)', async () => {
  const points = [{ lat: -44.9289, lon: 168.735 }, { lat: -44.8, lon: 168.9 }];
  const xc = (await import('./route-suggestions')).routeSuggestions;
  const baseRoute = {
    closed: false,
    distanceKm: 42,
    xcMultiplier: 1,
    xcPoints: 42,
    legShares: [1],
    startFrame: 'f01',
    startTime: '2026-12-28T01:00:00.000Z',
    arrivalTime: '2026-12-28T03:00:00.000Z',
    durationMinutes: 120,
    averageSpeedKmh: 21,
    cruxClearanceM: 500,
    meanClimbMps: 2.1,
    robustLate30m: true,
    domainClipped: false,
    turnpoints: [{ lat: -44.9289, lon: 168.735 }, { lat: -44.55, lon: 168.735 }]
  };
  const estimate = {
    version: 1 as const,
    model: 'gfs',
    buildId: 'b1',
    origin: { lat: -44.9289, lon: 168.735, groundM: 1130 },
    localSolarDate: '2026-12-28',
    trimSpeedKmh: 39,
    summary: {
      maxOpenKm: 42,
      maxFaiTriangleKm: 0,
      maxFlatTriangleKm: 0,
      maxOutAndReturnKm: 36,
      recommendedMode: 'oar' as const,
      bestStartFrame: 'f01',
      bestBearingDeg: 0,
      unflyableReason: null
    },
    routes: [
      { ...baseRoute, mode: 'oar' as const, distanceKm: 36, xcPoints: 36, closed: true },
      { ...baseRoute, mode: 'open' as const, dangerAirspace: true }
    ]
  };
  const html = renderToString(<RouteStrip
    points={points} profile={null} verdict={null} current={false} taskBlocked={false} loading={false}
    speedKmh={39} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="Pacific/Auckland" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f01"
    hours={{ day: '2026-12-28', days: [], hours: [] }} hourConditions={null} hoursStale={false}
    suggesting={false} xc={xc} estimate={estimate} actions={{} as RouteActions}
  />);
  const win = new Window();
  win.document.body.innerHTML = html;
  try {
    const openBtn = win.document.querySelector('.route-suggest-pill[data-mode=open]')!;
    const oarBtn = win.document.querySelector('.route-suggest-pill[data-mode=oar]')!;
    expect(openBtn.querySelector('.route-verdict[data-tone="warn"]')?.textContent).toBe('Danger');
    expect(openBtn.querySelector('.route-verdict svg.glyph')).not.toBeNull();
    expect(openBtn.getAttribute('aria-label')).toContain('Danger');
    expect(oarBtn.querySelector('.route-verdict')).toBeNull();
    expect(oarBtn.textContent).not.toContain('Danger');
    expect(oarBtn.getAttribute('aria-label')).not.toContain('Danger');
  } finally {
    void win.happyDOM.close();
  }
});

it('renders a terse Windy badge on suggested routes with windAdvisory and omits it when absent (#1597)', async () => {
  const points = [{ lat: -44.9289, lon: 168.735 }, { lat: -44.8, lon: 168.9 }];
  const xc = (await import('./route-suggestions')).routeSuggestions;
  const baseRoute = {
    closed: false,
    distanceKm: 55,
    xcMultiplier: 1,
    xcPoints: 55,
    legShares: [1],
    startFrame: 'f01',
    startTime: '2026-12-28T01:00:00.000Z',
    arrivalTime: '2026-12-28T03:00:00.000Z',
    durationMinutes: 120,
    averageSpeedKmh: 27.5,
    cruxClearanceM: 500,
    meanClimbMps: 2.1,
    robustLate30m: true,
    domainClipped: false,
    turnpoints: [{ lat: -44.9289, lon: 168.735 }, { lat: -44.55, lon: 168.735 }]
  };
  const estimate = {
    version: 1 as const,
    model: 'gfs',
    buildId: 'b1',
    origin: { lat: -44.9289, lon: 168.735, groundM: 1130 },
    localSolarDate: '2026-12-28',
    trimSpeedKmh: 39,
    summary: {
      maxOpenKm: 55,
      maxFaiTriangleKm: 0,
      maxFlatTriangleKm: 0,
      maxOutAndReturnKm: 36,
      recommendedMode: 'open' as const,
      bestStartFrame: 'f01',
      bestBearingDeg: 0,
      unflyableReason: null
    },
    routes: [
      { ...baseRoute, mode: 'fai' as const, closed: true, dangerAirspace: true, windAdvisory: true },
      { ...baseRoute, mode: 'oar' as const, distanceKm: 36, xcPoints: 36, closed: true },
      { ...baseRoute, mode: 'open' as const, windAdvisory: true }
    ]
  };
  const html = renderToString(<RouteStrip
    points={points} profile={null} verdict={null} current={false} taskBlocked={false} loading={false}
    speedKmh={39} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!} airspace={false}
    timeZone="Pacific/Auckland" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f01"
    hours={{ day: '2026-12-28', days: [], hours: [] }} hourConditions={null} hoursStale={false}
    suggesting={false} xc={xc} estimate={estimate} actions={{} as RouteActions}
  />);
  const win = new Window();
  win.document.body.innerHTML = html;
  try {
    const faiBtn = win.document.querySelector('.route-suggest-pill[data-mode=fai]')!;
    const openBtn = win.document.querySelector('.route-suggest-pill[data-mode=open]')!;
    const oarBtn = win.document.querySelector('.route-suggest-pill[data-mode=oar]')!;
    expect(openBtn.querySelector('.route-verdict[data-tone="warn"]')?.textContent).toBe('Windy');
    expect(openBtn.querySelector('.route-verdict svg.glyph')).not.toBeNull();
    expect(openBtn.getAttribute('aria-label')).toContain('Windy');
    expect(oarBtn.querySelector('.route-verdict')).toBeNull();
    expect(oarBtn.textContent).not.toContain('Windy');
    expect(oarBtn.getAttribute('aria-label')).not.toContain('Windy');

    // Co-occurring dangerAirspace + windAdvisory renders both terse badges with distinct icons and combined tip/aria-label
    const faiBadges = [...faiBtn.querySelectorAll('.route-verdict[data-tone="warn"]')];
    expect(faiBadges.map(b => b.textContent)).toEqual(['Danger', 'Windy']);
    const [dangerSvg, windSvg] = faiBadges.map(b => b.querySelector('svg.glyph')?.innerHTML);
    expect(dangerSvg).toBeTruthy();
    expect(windSvg).toBeTruthy();
    expect(dangerSvg).not.toBe(windSvg);
    const faiTitle = faiBtn.getAttribute('title') ?? '';
    expect(faiTitle.length).toBeGreaterThan(0);
    expect(faiTitle.length).toBeLessThanOrEqual(40);
    expect(faiBtn.getAttribute('aria-label')).toContain('Danger');
    expect(faiBtn.getAttribute('aria-label')).toContain('Windy');
  } finally {
    void win.happyDOM.close();
  }
});

it('keeps the route in an open 3D view while its forecast is checked again, and clears it with the route', () => {
  const window = new Window();
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('HTMLElement', window.HTMLElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const theme = createStartup('', null, false).initial.intent.windgramTheme!;
  const two = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const draw = (points: typeof two, loading: boolean) => act(() => render(<RouteStrip
    points={points} profile={null} verdict={null} current={!loading} taskBlocked={false} loading={loading} speedKmh={36} units="metric" theme={theme}
    airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame={null}
    hours={{ day: '2026-12-08', days: [], hours: [] }} hourConditions={[]} hoursStale={false} actions={{} as RouteActions}
  />, host));
  try {
    draw(two, false);
    openRouteSnowglobe({ points: two, speedMps: 10 });
    draw(two, true);
    expect(snowglobeRoute.value?.points).toBe(two);
    draw([], false);
    expect(snowglobeRoute.value).toBeNull();
  } finally {
    act(() => render(null, host));
    resetSnowglobeState();
    vi.unstubAllGlobals();
  }
});
