import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountWindgram } from './dom.ts';
import { readWindgram } from './model.ts';
import { placeWindgramCallout } from './windgram-callout-placement.ts';
import type { WindgramTelemetryStrip } from './windgram-readout.ts';
import { FakeElement, fixture, point } from './windgram-test-fixture.ts';
import { add, dataNodes, dayView, forecastOf, merged, siteTerrain, svgHost, yAt } from '../../../tests/windgram-harness.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Windgram interaction', () => {
  it('snaps magnetically within 16px of Top of Lift, glides freely beyond 16px, and re-snaps via snapToTol', () => {
    const fix = fixture([20, 21]);
    const frames = merged(fix);
    frames[0].layers['usable-lift-msl']!.value = 2100;
    frames[0].layers['usable-lift-agl']!.value = 600;
    add(frames[0], { 'cloud-cover-total': 35 });
    const site = forecastOf(fix.build, point, frames, { siteTerrain: siteTerrain(1500) });
    const scene = dayView(site);
    const n = dataNodes('windgram-cursor', 'cursor-tol-ring', 'cursor-badge', 'cursor-agl', 'cursor-msl', 'cursor-meteo', 'cursor-soar');
    const { host, pointer } = svgHost(scene, n.map);
    const telemetries: WindgramTelemetryStrip[] = [];
    const chart = mountWindgram(host as unknown as HTMLElement, {
      view: scene, idPrefix: 'magnetic-card', selectedValidAt: scene.hours[0].validAt, inspectionMode: 'magnetic',
      onTelemetry: item => { if (item) telemetries.push(item); },
    });
    const expectSnapped = () => {
      expect(n.text('cursor-badge')).toBe('▲ TOP OF LIFT');
      expect(n.text('cursor-agl')).toBe('600 m AGL');
      expect(n.attr('cursor-tol-ring', 'visibility')).toBe('hidden');
    };

    // Selection opens on cloud-capped Top of Lift (2100 m < 2500 m thermal top) with a concise badge, cardinal wind, climb and cloud %.
    expectSnapped();
    expect(n.text('cursor-badge')).not.toContain('drag');
    expect(n.text('cursor-agl')).not.toContain('model AGL');
    expect(n.text('cursor-meteo')).not.toMatch(/\(\d+°\)/);
    expect(n.text('cursor-soar')).toMatch(/Climb \+\d+\.\d m\/s · Cloud 35%/);
    expect(telemetries.at(-1)?.snappedToTol).toBe(true);

    // Hovering within 16px vertically of TOL snaps onto TOL.
    const x = scene.hours[0].x, tolY = yAt(scene, 2100);
    pointer('pointermove', x, tolY - 11);
    expectSnapped();

    // Dragging inside the convective layer (>16px below TOL) frees the cursor.
    const midY = yAt(scene, 1800), touch = { pointerType: 'touch', pointerId: 2, isPrimary: true };
    pointer('pointerdown', x, tolY, touch);
    pointer('pointermove', x, midY, touch);
    pointer('pointerup', x, midY, touch);
    expect(n.text('cursor-badge')).toBe('ALTITUDE');
    expect(n.text('cursor-badge')).not.toContain('drag');
    expect(n.text('cursor-agl')).toMatch(/^\d+ m AGL$/);
    expect(n.text('cursor-agl')).not.toContain('model AGL');
    expect(n.attr('cursor-tol-ring', 'visibility')).toBe('visible');
    expect(n.text('cursor-meteo')).not.toMatch(/\(\d+°\)/);
    expect(n.text('cursor-soar')).toMatch(/Climb \+\d+\.\d m\/s · Cloud 35%/);
    expect(telemetries.at(-1)?.canSnapToTol).toBe(true);
    expect(telemetries.at(-1)?.altChip).toContain('↺ TOL');

    // The uncapped dry TOL hour has a positive peak climb in imperial.
    const imperial = dayView(site, { unitSystem: 'imperial' });
    expect(readWindgram(imperial, 1, imperial.hours[1].usableLiftTopM!).peakClimbMps).toBeGreaterThan(0);

    // The ↺ TOL chip action snaps back onto Top of Lift.
    chart.snapToTol();
    expectSnapped();
    expect(telemetries.at(-1)?.snappedToTol).toBe(true);

    // The bottom line of the chart reads 10 m AGL, where 10 m wind and temperature start.
    const unpinned = mountWindgram(host as unknown as HTMLElement, {
      view: scene, idPrefix: 'magnetic-bottom', selectedValidAt: scene.hours[0].validAt, inspectionMode: 'magnetic',
    });
    pointer('pointermove', x, scene.bottom, { pointerId: 3 });
    expect(n.text('cursor-badge')).toBe('ALTITUDE');
    expect(n.text('cursor-agl')).toBe('10 m AGL');
    expect(n.text('cursor-meteo').length).toBeGreaterThan(0);
    unpinned.dispose();
    chart.dispose();
  });

  it('restores the selected map lift card after hover and blur, and clears it on Escape', () => {
    const { sample, view } = fixture([20, 21]);
    sample.frames[1].layers['usable-lift-msl']!.value = 2200;
    sample.frames[1].layers['usable-lift-agl']!.value = 700;
    const scene = view(sample.frames);
    const n = dataNodes('windgram-cursor', 'cursor-agl', 'cursor-msl');
    const { host, pointer } = svgHost(scene, n.map);
    const chart = mountWindgram(host as unknown as HTMLElement, { view: scene, idPrefix: 'lift-card', selectedValidAt: scene.hours[0].validAt });
    const at = (type: string, y = scene.top + 10) => pointer(type, scene.hours[1].x, y);
    const expectLift = (agl: string, msl: string) => {
      expect(n.attr('windgram-cursor', 'visibility')).toBe('visible');
      expect([n.text('cursor-agl'), n.text('cursor-msl')]).toEqual([agl, msl]);
    };

    at('pointermove');
    expectLift('700 m AGL', '2,200 m MSL');
    at('pointermove', 0);
    expectLift('500 m AGL', '2,000 m MSL');
    at('pointermove');
    at('pointerleave');
    expectLift('500 m AGL', '2,000 m MSL');
    at('pointerdown');
    at('pointerup');
    host.dispatchEvent(new Event('blur'));
    expectLift('700 m AGL', '2,200 m MSL');
    host.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    at('pointerleave');
    expect(n.attr('windgram-cursor', 'visibility')).toBe('hidden');
    chart.dispose();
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
      const n = dataNodes('cursor-agl');
      const readout = new FakeElement('p');
      readout.id = 'scroll-readout';
      const { host, pointer } = svgHost(scene, n.map, () => offsetY);
      const telemetries: WindgramTelemetryStrip[] = [];
      const chart = mountWindgram(host as unknown as HTMLElement, {
        view: scene, idPrefix: 'ptr-reg', readout: readout as unknown as HTMLElement, inspectionMode: 'magnetic',
        onTelemetry: item => { if (item) telemetries.push(item); },
      });
      const x = scene.hours[0].x;

      // Move vertically within the same hour from 1,528 m AGL to 982 m AGL.
      pointer('pointermove', x, yAt(scene, 500 + 1528));
      expect(telemetries.at(-1)!.altChip).toContain('1,528 m AGL');
      expect(readout.textContent).toContain('1,528 m AGL');
      pointer('pointermove', x, yAt(scene, 500 + 982));
      expect(telemetries.at(-1)!.altChip).toContain('982 m AGL');
      vi.advanceTimersByTime(80);
      expect(readout.textContent).toContain('982 m AGL');

      // Scroll the container by 70 CSS pixels and point at the same chart position.
      offsetY = 70;
      pointer('pointermove', x, yAt(scene, 500 + 982) + 70);
      vi.advanceTimersByTime(80);
      expect(telemetries.at(-1)!.altChip).toContain('982 m AGL');
      expect(readout.textContent).toContain('982 m AGL');
      chart.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
