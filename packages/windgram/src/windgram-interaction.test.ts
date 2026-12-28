// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mountWindgram } from './windgram-dom.ts';
import { readWindgram } from './windgram-inspector.ts';
import { placeWindgramCallout } from './windgram-callout-placement.ts';
import { localDateKey } from './internal-meteo.ts';
import { add, dateView, dayView, fixture, forecastOf, merged, point, siteTerrain, stitchedView, svgHost } from '~tests/windgram-harness.ts';
import { heightToY } from './windgram-vertical.ts';
import { hourSpans } from './windgram-hit-test.ts';
import { buildWindgramView, type WindgramView } from './windgram-view.ts';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import { loadRealDay, REAL_DAYS } from './fixtures/real.ts';


describe('Windgram interaction', () => {
  it('leaves modified arrows to the browser', () => {
    const fix = fixture([14, 16, 18]), view = dayView(fix.forecast(merged(fix)));
    const { host } = svgHost(view), onSelectHour = vi.fn();
    const chart = mountWindgram(host, { view, idPrefix: 'arrows', selectedValidAt: view.hours[1]!.validAt, onSelectHour });
    for (const mod of ['altKey', 'ctrlKey', 'metaKey']) {
      const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true, [mod]: true });
      host.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onSelectHour).not.toHaveBeenCalled();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(onSelectHour).toHaveBeenCalledWith(view.hours[0]!.validAt);
    chart.dispose();
  });

  it('activates a day once by click alone, pointer or keyboard until disposed', () => {
    const fix = fixture([14, 16, 38, 40, 62, 64]);
    const site = fix.forecast(merged(fix));
    const dateKeys = [...new Set(site.hours.map(h => localDateKey(h.validAt, site.site.timeZone)))];
    const view = stitchedView(site, { dateKeys, widthPx: 480 });
    const { host } = svgHost(view);
    const onSelectDay = vi.fn();
    const chart = mountWindgram(host, { view, idPrefix: 'days', selectedValidAt: view.hours[0].validAt, onSelectDay });
    const day = host.querySelectorAll('[data-windgram-day]')[1]!;
    const click = (detail: number) => day.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    const check = () => {
      expect(onSelectDay).toHaveBeenCalledExactlyOnceWith(dateKeys[1]);
      onSelectDay.mockClear();
    };
    try {
      click(0);
      check();
      for (const key of ['Enter', ' ']) {
        day.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        check();
      }
      day.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      click(1);
      check();
    } finally {
      chart.dispose();
    }
    click(0);
    expect(onSelectDay).not.toHaveBeenCalled();
  });

  it('keeps the depth bracket clear on a narrow touch screen', () => {
    const tile = placeWindgramCallout({
      bounds: { left: 52, right: 328, top: 46, bottom: 294 }, width: 198, height: 68,
      cursorX: 247, cursorY: 139, touchMode: true, measure: { top: 92, bottom: 180 },
    });
    expect(tile.side).toBe('left');
    expect(tile.x + 198).toBeLessThan(247 + 10);
  });

  it('snaps magnetically within 16px of Top of Lift, glides freely beyond 16px, and re-snaps via snapToTol', () => {
    const fix = fixture([20, 21]);
    const frames = merged(fix);
    frames[0].layers['usable-lift-msl']!.value = 2100;
    frames[0].layers['usable-lift-agl']!.value = 600;
    add(frames[0], { 'cloud-cover-total': 35 });
    const site = forecastOf(fix.build, point, frames, { siteTerrain: siteTerrain(1500) });
    const scene = dayView(site);
    const { host, pointer, ...n } = svgHost(scene);
    const canSnap: boolean[] = [];
    const chart = mountWindgram(host, {
      view: scene, idPrefix: 'magnetic-card', selectedValidAt: scene.hours[0].validAt, onCanSnapToTol: item => canSnap.push(item),
    });
    const expectSnapped = () => {
      expect(n.text('cursor-badge')).toBe('▲ TOL');
      expect(n.text('cursor-agl')).toBe('600 m AGL');
      expect(n.attr('cursor-tol-ring', 'visibility')).toBe('hidden');
    };

    // The tile stays hidden at rest; hovering within 16px of cloud-capped Top of Lift (2100 m < 2500 m thermal top) snaps onto it.
    expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');
    const x = scene.hours[0].x, tolY = heightToY(scene, 2100);
    pointer('pointermove', x, tolY - 11);
    expectSnapped();
    expect(n.text('tile-climb-val')).toMatch(/^\+\d+\.\d m\/s$/);
    expect(canSnap.at(-1)).toBe(false);

    // Dragging inside the convective layer (>16px below TOL) frees the cursor.
    const midY = heightToY(scene, 1800), touch = { pointerType: 'touch', pointerId: 2, isPrimary: true };
    pointer('pointerdown', x, tolY, touch);
    pointer('pointermove', x, midY, touch);
    pointer('pointerup', x, midY, touch);
    expect(n.text('cursor-badge')).toBe('ALT');
    expect(n.text('cursor-agl')).toMatch(/^\d+ m AGL$/);
    expect(n.attr('cursor-tol-ring', 'visibility')).toBe('visible');
    expect(n.text('tile-climb-val')).toMatch(/^\+\d+\.\d m\/s$/);
    expect(canSnap.at(-1)).toBe(true);

    // The uncapped dry TOL hour has a positive peak climb in imperial.
    const imperial = dayView(site, { unitSystem: 'imperial' });
    expect(readWindgram(imperial, 1, imperial.hours[1].usableLiftTopM!).peakClimbMps).toBeGreaterThan(0);

    // The ↺ TOL chip action snaps back onto Top of Lift.
    chart.snapToTol();
    expectSnapped();
    expect(canSnap.at(-1)).toBe(false);

    // The bottom line of the chart reads 10 m AGL, where 10 m wind and temperature start.
    const unpinned = mountWindgram(host, {
      view: scene, idPrefix: 'magnetic-bottom', selectedValidAt: scene.hours[0].validAt,
    });
    pointer('pointermove', x, scene.bottom, { pointerId: 3 });
    expect(n.text('cursor-badge')).toBe('ALT');
    expect(n.text('cursor-agl')).toBe('10 m AGL');
    unpinned.dispose();
    chart.dispose();
  });

  it.each([
    ['cumulus-streets', '16', 3000, 'Cu ↕ 1,269 m', 'Cumulus depth 1,269 m'],
    ['cu-under-deck', '16', 2240, 'Gap ↕ 129 m', 'Cloud gap 129 m'],
    ['overdevelopment', '15', 3000, 'OD ↕ 8,066 m', '10,050 m MSL'],
  ] as const)('brackets %s, retaining the full reading beyond the plot', (id, h, z, label, spoken) => {
    const s = SCENARIOS.find(s => s.id === id)!;
    const scene = dateView(scenarioForecast(s), s.date, { widthPx: 640 });
    const { x, validAt } = scene.hours.find(hour => hour.label === h)!;
    const { host, pointer, text, attr } = svgHost(scene);
    const readout = document.createElement('p');
    const chart = mountWindgram(host, { view: scene, idPrefix: id, readout, selectedValidAt: validAt });
    pointer('pointermove', x, heightToY(scene, z));
    const path = attr('cursor-span', 'd')!;
    expect(path).toMatch(/^M/);
    expect(path.endsWith(`V${scene.top}`)).toBe(id === 'overdevelopment');
    expect(text('tile-cloud-text')).toBe(label);
    expect(readout.textContent).toContain(spoken);
    pointer('pointermove', x, scene.bottom);
    expect(attr('cursor-span', 'd')).toBe('');
    chart.dispose();
  });

  it('keeps the bracket inside a panned plot beside the pinned axis', () => {
    const s = SCENARIOS.find(s => s.id === 'cu-under-deck')!;
    const view = dateView(scenarioForecast(s), s.date, { widthPx: 640 });
    const { host, attr, pointer } = svgHost(view);
    const chart = mountWindgram(host, { view, idPrefix: 'panned' });
    const x = view.hours.find(h => h.label === '12')!.x;
    const axis = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    axis.classList.add('wg-axis-pin');
    host.querySelector('svg.windgram')!.after(axis);
    vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, x - 8, view.height));
    pointer('pointermove', x, heightToY(view, 1900));
    const path = attr('cursor-span', 'd')!;
    expect(Number(path.slice(1).split(' ')[0])).toBeGreaterThan(x);
    chart.dispose();
  });

  it('allows a gap inside the lift snap radius to be inspected on touch', () => {
    const s = SCENARIOS.find(s => s.id === 'cu-under-deck')!;
    const view = dateView(scenarioForecast(s), s.date, { widthPx: 360, heightRange: 'soaring' });
    const { host, pointer, text } = svgHost(view);
    const chart = mountWindgram(host, { view, idPrefix: 'short-gap' });
    const hour = view.hours.find(h => h.label === '13')!;
    const touch = { pointerType: 'touch', pointerId: 3, isPrimary: true };
    const y = heightToY(view, 1575);
    expect(Math.abs(heightToY(view, hour.usableLiftTopM!) - y)).toBeLessThan(16);
    pointer('pointerdown', hour.x, y, touch);
    pointer('pointerup', hour.x, y, touch);
    expect(text('tile-cloud-text')).toBe('Gap ↕ 110 m');
    chart.dispose();
  });

  it('distinguishes a gap from lift just inside the Cu base tolerance', () => {
    const s = SCENARIOS.find(s => s.id === 'spring-thermic')!;
    const view = dateView(scenarioForecast(s), s.date, { widthPx: 320, heightRange: 'full' });
    const { host, pointer, text } = svgHost(view);
    const chart = mountWindgram(host, { view, idPrefix: 'near-base' });
    const hour = view.hours.find(h => h.label === '14')!;
    pointer('pointermove', hour.x, heightToY(view, 2300));
    expect(text('tile-cloud-text')).toBe('Gap ↕ 327 m');
    pointer('pointermove', hour.x, heightToY(view, hour.usableLiftTopM!));
    expect(text('cursor-badge')).toBe('▲ TOL');
    chart.dispose();
  });

  it('steps through a full-height gap and stops at lift once in either direction', () => {
    const s = SCENARIOS.find(s => s.id === 'cu-under-deck')!;
    const view = dateView(scenarioForecast(s), s.date, { widthPx: 320, heightRange: 'full' });
    const selectedValidAt = view.hours.find(h => h.label === '16')!.validAt;
    const { host, text, attr, pointer } = svgHost(view);
    const readout = document.createElement('p');
    const chart = mountWindgram(host, { view, idPrefix: 'full-gap', readout, selectedValidAt });
    const press = (key: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key }));
    for (let i = 0; i < 4; i++) press('ArrowUp');
    expect(text('tile-cloud-text')).toBe('Gap ↕ 129 m');
    expect(readout.textContent).toContain('Cloud gap 129 m');
    expect(attr('cursor-span', 'd')).toMatch(/^M/);
    for (let i = 0; i < 4; i++) press('ArrowDown');
    expect(text('cursor-badge')).toBe('▲ TOL');
    press('ArrowDown');
    expect(text('cursor-msl')).toBe('1,761 m MSL');
    press('ArrowUp');
    expect(text('cursor-badge')).toBe('▲ TOL');
    press('Escape');
    expect(attr('cursor-span', 'd')).toBe('');
    const x = view.hours.find(h => h.label === '16')!.x;
    pointer('pointermove', x, heightToY(view, 2240));
    expect(text('tile-cloud-text')).toBe('Gap ↕ 129 m');
    pointer('pointermove', x, heightToY(view, 2070));
    expect(text('tile-cloud-text')).toBe('Cu ↕ 318 m');
    pointer('pointermove', x, heightToY(view, 1861));
    expect(text('tile-cloud-text')).toBe('Deck ↕ 489 m');
    expect(text('cursor-badge')).toBe('▲ TOL');
    chart.dispose();
  });

  it('shows the tile on hover and pin, and hides it on leave, blur and Escape', () => {
    const { sample, view } = fixture([20, 21]);
    sample.frames[1].layers['usable-lift-msl']!.value = 2200;
    sample.frames[1].layers['usable-lift-agl']!.value = 700;
    const scene = view(sample.frames);
    const { host, pointer, ...n } = svgHost(scene);
    const chart = mountWindgram(host, { view: scene, idPrefix: 'lift-card', selectedValidAt: scene.hours[0].validAt });
    const at = (type: string) => pointer(type, scene.hours[1].x, heightToY(scene, 2200));
    const visibility = () => n.attr('windgram-cursor', 'visibility');

    // Mounting adds the selected hour's column and its playhead on the time axis.
    expect(n.attr('selected-hour', 'visibility')).toBe('visible');
    expect(Number(n.attr('selected-hour', 'width'))).toBeGreaterThan(0);
    expect(n.attr('selected-head', 'visibility')).toBe('visible');
    expect(Number(n.attr('selected-head', 'cx'))).toBeCloseTo(scene.hours[0].x, 1);

    at('pointermove');
    expect(visibility()).toBe('visible');
    expect([n.text('cursor-agl'), n.text('cursor-msl')]).toEqual(['700 m AGL', '2,200 m MSL']);
    at('pointerleave');
    expect(visibility()).toBe('hidden');
    at('pointerdown');
    at('pointerup');
    expect(visibility()).toBe('visible');
    host.dispatchEvent(new FocusEvent('blur'));
    expect(visibility()).toBe('hidden');
    at('pointerdown');
    at('pointerup');
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(visibility()).toBe('hidden');
    chart.dispose();
  });

  it('names the airspace only under the inspected tile, no-go first, and in the readout', () => {
    const fix = fixture([12, 13, 14]);
    const scene = dayView(fix.forecast(merged(fix)), {
      heightRange: 'soaring', widthPx: 620,
      airspace: [{ tag: 'CTR ANNECY D SFC–4000ft', kind: 'ctl', cls: 'D', floor: null, ceiling: { m: 4000, text: '' } }, { tag: 'R 99', kind: 'nogo', cls: '', floor: null, ceiling: { m: 2000, agl: true, text: '' } }]
    });
    const { host, pointer, ...n } = svgHost(scene);
    const readout = document.createElement('p');
    const chart = mountWindgram(host, { view: scene, idPrefix: 'airspace-card', selectedValidAt: scene.hours[0].validAt, readout });
    const rows = () => [...host.querySelectorAll('[data-cursor-airspace] text')].map(node => node.textContent);
    expect(rows()).toEqual([]);
    pointer('pointermove', scene.hours[1].x, heightToY(scene, 1500));
    expect(n.attr('windgram-cursor', 'visibility')).toBe('visible');
    expect(rows()).toEqual(['R 99', 'CTR ANNECY D SFC–4000ft']);
    const chip = host.querySelector('[data-cursor-airspace] g');
    pointer('pointermove', scene.hours[1].x, heightToY(scene, 1600));
    expect(host.querySelector('[data-cursor-airspace] g')).toBe(chip);
    expect(readout.textContent).toContain('R 99 · CTR ANNECY D SFC–4000ft');
    chart.dispose();
  });

  it('marks the hour a click would pick on the time track, and points over the rows', () => {
    const { sample, view } = fixture([12, 13, 14]);
    const scene = view(sample.frames);
    const { host, pointer, ...n } = svgHost(scene);
    const chart = mountWindgram(host, { view: scene, idPrefix: 'track-card', selectedValidAt: scene.hours[0].validAt });
    const track = host.querySelectorAll('.wg-time-track');
    expect(track.length).toBe(1);
    expect(Number(track[0]!.getAttribute('x'))).toBeCloseTo(scene.hours[0].x - scene.columnWidth / 2, 1);
    const chip = () => n.attr('hover-hour', 'visibility') === 'visible'
      ? Number(n.attr('hover-hour', 'x')) + Number(n.attr('hover-hour', 'width')) / 2 : null;
    const row = scene.bottom + 12, plot = heightToY(scene, scene.floorM + 400);

    pointer('pointermove', scene.hours[1].x, plot);
    expect(chip()).toBeCloseTo(scene.hours[1].x, 0);
    expect(host.style.cursor).toBe('');
    pointer('pointermove', scene.hours[2].x, row);
    expect(chip()).toBeCloseTo(scene.hours[2].x, 0);
    expect(host.style.cursor).toBe('pointer');
    pointer('pointermove', scene.hours[2].x, scene.bottom + 40);
    expect([chip(), host.style.cursor]).toEqual([null, '']);

    // A click picks the hour under the chip, where the selected pill takes over; the chip follows on after the click.
    pointer('pointerdown', scene.hours[2].x, row);
    pointer('pointerup', scene.hours[2].x, row);
    expect(chip()).toBeNull();
    pointer('pointermove', scene.hours[1].x, row);
    expect(chip()).toBeCloseTo(scene.hours[1].x, 0);

    // A drag carries the selection, and the chip stays off the selected hour.
    pointer('pointerdown', scene.hours[1].x, plot);
    pointer('pointermove', scene.hours[0].x, plot);
    expect(chip()).toBeNull();
    pointer('pointerup', scene.hours[0].x, plot);
    pointer('pointerleave', scene.hours[0].x, plot);
    expect([chip(), host.style.cursor]).toEqual([null, '']);
    chart.dispose();
  });

  it('splits the time track around a day panel\'s uncovered hours', () => {
    const hours = [10, 20, 30, 40, 50].map(x => ({ x }));
    const panel = { startHourIndex: 0, endHourIndex: 4, columnWidth: 10, uncoveredSpans: [{ x: 25, width: 10 }] };
    const spans = hourSpans({ hours, dayPanels: [panel], columnWidth: 10 } as unknown as WindgramView, [0, 1, 2, 3, 4]);
    expect(spans).toEqual([{ left: 5, right: 25 }, { left: 35, right: 55 }]);
  });

  it('places the floating callout in calm sky pockets away from cursor bullseye and convective dome with hysteresis', () => {
    const bounds = { left: 46, top: 46, right: 616, bottom: 296 };
    const place = (cursorX: number, cursorY: number, ceilingSamples: { x: number; ceilingY: number }[], preferredSide: 'left' | 'right') =>
      placeWindgramCallout({ cursorX, cursorY, width: 178, height: 74, bounds, ceilingSamples, preferredSide });
    // Cursor at the convective peak (300, 72): the callout neither covers it nor sits inside the dome.
    const peak = place(300, 72, [[100, 220], [260, 85], [300, 72], [340, 80], [520, 230]].map(([x, ceilingY]) => ({ x, ceilingY })), 'right');
    const overlapsCursor = 300 >= peak.x - 8 && 300 <= peak.x + 178 + 8 && 72 >= peak.y - 8 && 72 <= peak.y + 74 + 8;
    expect(overlapsCursor).toBe(false);
    expect(peak.x).toBeGreaterThanOrEqual(bounds.left + 4);
    expect(peak.x + 178).toBeLessThanOrEqual(bounds.right - 4);

    // Hysteresis keeps preferredSide steady across symmetric sky pockets.
    const flat = [{ x: 150, ceilingY: 230 }, { x: 450, ceilingY: 230 }];
    expect(place(330, 210, flat, 'right').side).toBe('right');
    expect(place(330, 210, flat, 'left').side).toBe('left');
  });

  it('keeps visual and accessible altitudes in agreement across same-hour vertical pointer motion and parent container scroll', async () => {
    vi.useFakeTimers();
    try {
      const fix = fixture([18], 1);
      const [frame] = merged(fix);
      frame.profile.modelTerrainM = 500;
      frame.layers['usable-lift-msl']!.value = 2400;
      frame.layers['usable-lift-agl']!.value = 1900;
      const scene = dayView(forecastOf(fix.build, point, [frame], { siteTerrain: siteTerrain(500) }));
      let offsetY = 0;
      const readout = document.createElement('p');
      const { host, pointer, ...n } = svgHost(scene, () => offsetY);
      const chart = mountWindgram(host, { view: scene, idPrefix: 'ptr-reg', readout });
      const x = scene.hours[0].x;

      // Move vertically within the same hour from 1,528 m AGL to 982 m AGL.
      pointer('pointermove', x, heightToY(scene, 500 + 1528));
      expect(n.text('cursor-agl')).toBe('1,528 m AGL');
      expect(readout.textContent).toContain('1,528 m AGL');
      pointer('pointermove', x, heightToY(scene, 500 + 982));
      expect(n.text('cursor-agl')).toBe('982 m AGL');
      vi.advanceTimersByTime(80);
      expect(readout.textContent).toContain('982 m AGL');

      // Scroll the container by 70 CSS pixels and point at the same chart position.
      offsetY = 70;
      pointer('pointermove', x, heightToY(scene, 500 + 982) + 70);
      vi.advanceTimersByTime(80);
      expect(n.text('cursor-agl')).toBe('982 m AGL');
      expect(readout.textContent).toContain('982 m AGL');
      chart.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('yields vertical touch drags on pan-y charts while keeping sideways scrub, tap, and pinch; preserves pan-x', () => {
    const fix = fixture([12, 13, 14]);
    const scene = dayView(fix.forecast(merged(fix)), { widthPx: 480 });
    const { host, pointer, ...n } = svgHost(scene);
    document.body.append(host);
    const onSelectHour = vi.fn(), onZoomMode = vi.fn();
    const chart = mountWindgram(host, {
      view: scene, idPrefix: 'pan-y-card', selectedValidAt: scene.hours[0].validAt, onSelectHour, onZoomMode,
    });
    try {
      const svg = host.querySelector<SVGSVGElement>('svg.windgram')!;
      const y0 = heightToY(scene, scene.floorM + 400);
      const y1 = heightToY(scene, scene.floorM + 1000);
      const touch = { pointerType: 'touch', pointerId: 10, isPrimary: true };

      // pan-y (launch page): vertical drag yields to page scroll without showing the cursor.
      svg.style.touchAction = 'pan-y';
      pointer('pointerdown', scene.hours[1].x, y0, touch);
      pointer('pointermove', scene.hours[1].x + 2, y1, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');
      pointer('pointerup', scene.hours[1].x + 2, y1, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');
      expect(onSelectHour).not.toHaveBeenCalled();

      // pan-y: sideways drag scrubs across hours.
      pointer('pointerdown', scene.hours[0].x, y0, touch);
      pointer('pointermove', scene.hours[2].x, y0 + 2, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('visible');
      expect(onSelectHour).toHaveBeenCalledWith(scene.hours[2].validAt);
      pointer('pointerup', scene.hours[2].x, y0 + 2, touch);
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');

      // pan-y: tap pins hour and height.
      onSelectHour.mockClear();
      pointer('pointerdown', scene.hours[1].x, y1, touch);
      pointer('pointerup', scene.hours[1].x, y1, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('visible');
      expect(onSelectHour).toHaveBeenCalledWith(scene.hours[1].validAt);

      // pan-y: two-finger pinch switches out to 3d.
      pointer('pointerdown', 100, y0, { pointerType: 'touch', pointerId: 21, isPrimary: true });
      pointer('pointerdown', 300, y0, { pointerType: 'touch', pointerId: 22, isPrimary: false });
      pointer('pointermove', 170, y0, { pointerType: 'touch', pointerId: 21, isPrimary: true });
      pointer('pointermove', 230, y0, { pointerType: 'touch', pointerId: 22, isPrimary: false });
      expect(onZoomMode).toHaveBeenCalledWith('out');
      pointer('pointerup', 170, y0, { pointerType: 'touch', pointerId: 21, isPrimary: true });
      pointer('pointerup', 230, y0, { pointerType: 'touch', pointerId: 22, isPrimary: false });

      // pan-y: two-finger spread on stitched 3d switches in to 1d.
      const multi = fixture([14, 15, 16, 38, 39, 40]);
      const multiSite = multi.forecast(merged(multi));
      const dateKeys = [...new Set(multiSite.hours.map(h => localDateKey(h.validAt, multiSite.site.timeZone)))];
      const stitched = stitchedView(multiSite, { dateKeys, widthPx: 480 });
      const { host: stitchedHost, pointer: stitchedPointer } = svgHost(stitched);
      document.body.append(stitchedHost);
      const onSpreadZoom = vi.fn();
      const stitchedChart = mountWindgram(stitchedHost, {
        view: stitched, idPrefix: 'pan-y-3d', selectedValidAt: stitched.hours[0].validAt, onZoomMode: onSpreadZoom,
      });
      try {
        stitchedHost.querySelector<SVGSVGElement>('svg.windgram')!.style.touchAction = 'pan-y';
        stitchedPointer('pointerdown', 175, y0, { pointerType: 'touch', pointerId: 31, isPrimary: true });
        stitchedPointer('pointerdown', 225, y0, { pointerType: 'touch', pointerId: 32, isPrimary: false });
        stitchedPointer('pointermove', 90, y0, { pointerType: 'touch', pointerId: 31, isPrimary: true });
        stitchedPointer('pointermove', 310, y0, { pointerType: 'touch', pointerId: 32, isPrimary: false });
        expect(onSpreadZoom).toHaveBeenCalledWith('in', expect.any(String));
        stitchedPointer('pointerup', 90, y0, { pointerType: 'touch', pointerId: 31, isPrimary: true });
        stitchedPointer('pointerup', 310, y0, { pointerType: 'touch', pointerId: 32, isPrimary: false });
      } finally {
        stitchedChart.dispose();
        stitchedHost.remove();
      }

      // pan-x (Place card): sideways drag yields, vertical drag inspects.
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      onSelectHour.mockClear();
      svg.style.touchAction = 'pan-x';
      pointer('pointerdown', scene.hours[0].x, y0, touch);
      pointer('pointermove', scene.hours[2].x, y0 + 2, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');
      pointer('pointerup', scene.hours[2].x, y0 + 2, touch);
      expect(onSelectHour).not.toHaveBeenCalled();

      pointer('pointerdown', scene.hours[1].x, y0, touch);
      pointer('pointermove', scene.hours[1].x + 2, y1, touch);
      expect(n.attr('windgram-cursor', 'visibility')).toBe('visible');
      pointer('pointerup', scene.hours[1].x + 2, y1, touch);
    } finally {
      chart.dispose();
      host.remove();
    }
  });

  it('reads screen geometry once per pointermove (hover and drag) and tap without double forced reflow', () => {
    const fix = fixture([12, 13, 14]);
    const scene = dayView(fix.forecast(merged(fix)), { widthPx: 480 });
    const { host, pointer, attr } = svgHost(scene);
    const chart = mountWindgram(host, { view: scene, idPrefix: 'single-geo', selectedValidAt: scene.hours[0].validAt });
    const svg = host.querySelector<SVGSVGElement>('svg.windgram')!;
    const rectSpy = vi.spyOn(host, 'getBoundingClientRect');
    const ctmSpy = vi.spyOn(svg, 'getScreenCTM');
    const y0 = heightToY(scene, scene.floorM + 400);
    const y1 = heightToY(scene, scene.floorM + 700);
    try {
      // Mouse hover over plot: readGeometry() runs once (reused across hoverCue, resolvePointer, and cursorPainter.paint).
      rectSpy.mockClear();
      ctmSpy.mockClear();
      pointer('pointermove', scene.hours[1].x, y0);
      expect(attr('windgram-cursor', 'visibility')).toBe('visible');
      expect(rectSpy).toHaveBeenCalledTimes(1);
      expect(ctmSpy).toHaveBeenCalledTimes(1);

      // Subsequent mouse hover move also reads geometry once.
      rectSpy.mockClear();
      ctmSpy.mockClear();
      pointer('pointermove', scene.hours[2].x, y1);
      expect(rectSpy).toHaveBeenCalledTimes(1);
      expect(ctmSpy).toHaveBeenCalledTimes(1);

      // Touch drag across hours (triggering onSelectHour) reads geometry once per pointermove.
      const touch = { pointerType: 'touch', pointerId: 5, isPrimary: true };
      pointer('pointerdown', scene.hours[2].x, y0, touch);
      rectSpy.mockClear();
      ctmSpy.mockClear();
      pointer('pointermove', scene.hours[0].x, y1, touch);
      expect(rectSpy).toHaveBeenCalledTimes(1);
      expect(ctmSpy).toHaveBeenCalledTimes(1);
      pointer('pointerup', scene.hours[0].x, y1, touch);

      // Tap to pin reads geometry once on pointerup.
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      pointer('pointerdown', scene.hours[1].x, y0, touch);
      rectSpy.mockClear();
      ctmSpy.mockClear();
      pointer('pointerup', scene.hours[1].x, y0, touch);
      expect(attr('windgram-cursor', 'visibility')).toBe('visible');
      expect(rectSpy).toHaveBeenCalledTimes(1);
      expect(ctmSpy).toHaveBeenCalledTimes(1);
    } finally {
      chart.dispose();
    }
  });
});

describe('Windgram selected-hour pill', () => {
  it('hides the half-hour labels the pill would cover', async () => {
    const day = REAL_DAYS.find(d => d.id === 'alice-springs')!; // UTC+9:30: labels like 12:30
    const forecast = await loadRealDay(day);
    const timeZone = forecast.site.timeZone;
    const scene = buildWindgramView(forecast, { unitSystem: 'metric', timeZone, widthPx: 440, hours: { timeZone, dateKey: day.date } });
    const host = document.createElement('div');
    document.body.append(host);
    const chart = mountWindgram(host, { view: scene, idPrefix: 'pill', selectedValidAt: scene.hours[scene.selectedHourIndex]!.validAt });
    const pill = host.querySelector('.wg-now-pill')!;
    const [left, right] = [Number(pill.getAttribute('x')), Number(pill.getAttribute('x')) + Number(pill.getAttribute('width'))];
    const shown = [...host.querySelectorAll('.wg-hour:not(.wg-hour-top):not([data-now]):not([data-pill-hidden])')];
    expect(host.querySelectorAll('[data-pill-hidden]').length).toBeGreaterThan(0);
    for (const label of shown) {
      const x = Number(label.getAttribute('x')), half = (label.textContent ?? '').length * 3.3;
      expect(x + half < left || x - half > right, label.textContent ?? '').toBe(true);
    }
    chart.dispose();
  });
});
