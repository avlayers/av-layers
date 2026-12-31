// @vitest-environment happy-dom
import { waitFor } from '~tests/wait-for.js';
import { render, type ComponentProps } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDismissStack } from '../../app/dismiss-stack';
import type { AirspaceSliceData, SliceShelf } from './airspace-slice';
import { AirspaceInspector } from './airspace-inspector';
import {
  altitudeTicks, azimuthAxisLabels, chartFloorM, defaultAirspaceScale, formatShelfStrip, terrainMaxM, terrainMinM
} from './airspace-inspector-model';

const SHELVES: readonly SliceShelf[] = [
  {
    id: 'ctr-1', kind: 'ctl', cls: 'D', name: 'ANNECY CTR', shortName: 'CTR ANNECY',
    limitsText: 'SFC–4000ft', fromM: -4000, toM: 2000, floorM: null, ceilingM: 1219, lateralDistM: 0
  },
  {
    id: 'r-42', kind: 'nogo', cls: '', name: 'R 42', shortName: 'R 42',
    limitsText: '500ft AGL–3000ft', fromM: 3200, toM: 9000, floorM: 950, ceilingM: 1714, lateralDistM: 3200
  },
  {
    id: 'rmz-1', kind: 'radio', cls: 'G', equipment: 'RMZ', name: 'VALLEY', shortName: 'VALLEY',
    limitsText: 'SFC–2500ft', fromM: -12000, toM: -6000, floorM: null, ceilingM: 762, lateralDistM: 6000
  }
];

function mockSlice(shelves: readonly SliceShelf[] = SHELVES) {
  return vi.fn(async ({ azimuthDeg, radiusM = 20_000 }: { azimuthDeg: number; radiusM?: number }): Promise<AirspaceSliceData> => ({
    radiusM,
    azimuthDeg,
    shelves,
    footprints: [{ id: 'ctr-1', kind: 'ctl', rings: [[[-4, -4], [2, -4], [2, 4], [-4, 4]]] }],
    tileFailed: false
  }));
}

describe('airspace-inspector-model', () => {
  it('auto-selects FL180 by default and FL250 when terrain exceeds 3,000 m MSL', () => {
    expect(defaultAirspaceScale(null)).toBe('fl180');
    expect(defaultAirspaceScale(undefined)).toBe('fl180');
    expect(defaultAirspaceScale(1200)).toBe('fl180');
    expect(defaultAirspaceScale(3000)).toBe('fl180');
    expect(defaultAirspaceScale(3001)).toBe('fl250');
    expect(terrainMaxM(new Float32Array([1200, NaN, 3450, 900]), 800)).toBe(3450);
  });

  it('keeps the lateral distance and unit together after class, equipment and published limits', () => {
    expect(formatShelfStrip(SHELVES[0]!, 'metric')).toBe('[D] CTR ANNECY · SFC–4000ft · 0\u00a0km');
    expect(formatShelfStrip(SHELVES[1]!, 'metric')).toBe('R 42 · 500ft AGL–3000ft · 3.2\u00a0km');
    expect(formatShelfStrip(SHELVES[1]!, 'imperial')).toBe('R 42 · 500ft AGL–3000ft · 2.0\u00a0mi');
    expect(formatShelfStrip(SHELVES[2]!, 'metric')).toBe('[G] RMZ VALLEY · SFC–2500ft · 6.0\u00a0km');
  });

  it('produces cardinal axis labels and altitude ticks', () => {
    expect(azimuthAxisLabels(90)).toEqual({ left: 'W', right: 'E', label: '090°' });
    expect(azimuthAxisLabels(0)).toEqual({ left: 'S', right: 'N', label: '000°' });
    expect(altitudeTicks('fl180', 'metric', 0).at(-1)).toEqual({ m: 5500, label: 'FL180' });
    expect(altitudeTicks('fl250', 'imperial', 0).at(-1)).toEqual({ m: 7620, label: 'FL250' });
  });

  it('floors the chart just under the lowest terrain on clean ticks, at 0 on the coast, a step under the top', () => {
    expect(terrainMinM(new Float32Array([1200, NaN, 3450, 1100]), 1700)).toBe(1100);
    expect(terrainMinM(new Float32Array([NaN]), null)).toBeNull();
    expect(chartFloorM('fl180', 'metric', null)).toBe(0);
    expect(chartFloorM('fl180', 'metric', 2)).toBe(0);
    expect(chartFloorM('fl180', 'metric', -30)).toBe(0);
    expect(chartFloorM('fl180', 'metric', 1650)).toBe(1500);
    expect(chartFloorM('fl250', 'metric', 1100)).toBe(1000);
    expect(chartFloorM('fl180', 'imperial', 1000)).toBeCloseTo(2500 * 0.3048);
    // 10k over a 3,400 m site keeps one tick step of chart under the top.
    expect(chartFloorM('10k', 'metric', 3400)).toBe(2000);
    expect(chartFloorM('10k', 'imperial', 3400)).toBeCloseTo(8000 * 0.3048);
    expect(altitudeTicks('fl180', 'metric', 1500).map(t => t.label)).toEqual(['1.5 km', '2 km', '3 km', '4 km', '5 km', 'FL180']);
    expect(altitudeTicks('fl250', 'imperial', 2500 * 0.3048).map(t => t.label)).toEqual(['2.5k', '5k', '10k', '15k', '20k', 'FL250']);
    expect(altitudeTicks('10k', 'metric', 2000).map(t => t.label)).toEqual(['2 km', '3.0 km']);
    expect(altitudeTicks('fl180', 'metric', 0).map(t => t.label)).toEqual(['0', '1 km', '2 km', '3 km', '4 km', '5 km', 'FL180']);
  });
});

describe('AirspaceInspector component', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  let host: HTMLElement;
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); });
  afterEach(() => { render(null, host); host.remove(); });
  const mount = (props: Partial<ComponentProps<typeof AirspaceInspector>>) => render(
    <AirspaceInspector at={{ lat: 45.9, lon: 6.1 }} title="Annecy" elevationM={950} liftMslM={2400} cloudBase={false} units="metric" theme="stone"
      onClose={() => {}} loadSlice={mockSlice() as never} loadGround={vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(650)) as never} {...props} />, host);
  const buttons = (group: string) => [...host.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${group}"] button`)];
  const pressed = (items: readonly Element[]) => items.map(item => item.getAttribute('aria-pressed') === 'true');
  const shelves = () => [...host.querySelectorAll<SVGElement>('svg[role="group"] [role="button"]')];
  const status = () => host.querySelector('[role="status"]')!.textContent;
  const azimuth = () => host.querySelector('[role="slider"]')!.getAttribute('aria-valuenow');

  it('steps across visible shelves in slice order and wraps without reloading', async () => {
    const loadSlice = mockSlice();
    mount({ loadSlice });
    await waitFor(() => expect(shelves()).toHaveLength(3));
    const step = async (direction: string, index: number) => {
      host.querySelector<HTMLButtonElement>(`[aria-label="${direction} zone"]`)!.click();
      await flush();
      expect(status()).toBe(formatShelfStrip(SHELVES[index]!, 'metric'));
      expect(pressed(shelves())[index]).toBe(true);
    };
    await step('Next', 2);
    await step('Previous', 1);
    await step('Next', 2);
    await step('Next', 0);
    expect(loadSlice).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])('counts only the %i reachable zones against the full slice after lowering the scale', async visible => {
    const high = { ...SHELVES[1]!, floorM: 3500, ceilingM: 4600, limitsText: 'FL115–FL150' };
    const loadSlice = mockSlice([...SHELVES.slice(0, visible), high]);
    mount({ loadSlice });
    await waitFor(() => expect(shelves()).toHaveLength(visible + 1));
    expect(status()).toBe(visible ? '2 zones · 20 km' : '1 zone · 20 km');
    host.querySelector<HTMLButtonElement>('[aria-label="Previous zone"]')!.click();
    await waitFor(() => expect(status()).toBe(formatShelfStrip(high, 'metric')));
    buttons('Altitude scale')[0]!.click();
    await waitFor(() => expect(status()).toBe(visible ? '1/2 zones · 20 km' : '0/1 zone · 20 km'));
    expect(shelves()).toHaveLength(visible);
    expect(host.querySelectorAll('.airspace-strip button')).toHaveLength(visible ? 2 : 0);
    expect(loadSlice).toHaveBeenCalledTimes(1);
  });

  it('isolates a shelf on tap, keeps focus across re-renders, switches scale without reading again, rotates, and closes on dismiss', async () => {
    const ac = new AbortController(), stack = createDismissStack(document, ac.signal);
    const onClose = vi.fn(), loadSlice = mockSlice();
    const loadGround = vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(650));
    const props = { cloudBase: true, dryTopMslM: 2800, windFromDeg: 225, onClose, loadSlice: loadSlice as never, loadGround: loadGround as never };
    try {
      mount(props);
      await flush();
      // Default scale is FL180 for 950 m terrain.
      expect(pressed(buttons('Altitude scale'))).toEqual([false, true, false]);
      await waitFor(() => expect(shelves()).toHaveLength(3));
      const idle = status(), rects = shelves();

      // Tapping a shelf isolates it and names it in the strip; tapping it again clears.
      rects[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      expect(pressed(shelves())).toEqual([false, true, false]);
      expect(shelves().map(rect => rect.getAttribute('opacity'))).toEqual(['0.22', null, '0.22']);
      expect(status()).toBe(formatShelfStrip(SHELVES[1]!, 'metric'));
      // A re-render with a new onClose closure keeps focus on the shelf.
      rects[1]!.focus();
      mount({ ...props, onClose: () => onClose() });
      await flush();
      expect(document.activeElement).toBe(rects[1]);
      rects[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
      expect(status()).toBe(idle);
      expect(shelves().every(rect => !rect.hasAttribute('opacity'))).toBe(true);

      // Another scale reads neither the ground nor the slice again.
      const reads = [loadGround.mock.calls.length, loadSlice.mock.calls.length];
      buttons('Altitude scale')[0]!.click();
      await flush();
      expect(pressed(buttons('Altitude scale'))).toEqual([true, false, false]);
      expect([loadGround.mock.calls.length, loadSlice.mock.calls.length]).toEqual(reads);

      // Presets rotate the slice: N–S to 0°, Wind to 225°.
      for (const [index, deg] of [[0, 0], [2, 225]] as const) {
        buttons('Azimuth presets')[index]!.click();
        await waitFor(() => {
          expect(azimuth()).toBe(String(deg));
          expect(loadSlice).toHaveBeenLastCalledWith(expect.objectContaining({ azimuthDeg: deg }));
        });
      }

      // The compass slider turns 15° a key, and to where a pointer presses.
      const slider = host.querySelector<SVGElement>('[role="slider"]')!;
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await waitFor(() => expect(azimuth()).toBe('240'));
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      await waitFor(() => expect(azimuth()).toBe('225'));
      slider.getBoundingClientRect = () => ({ left: 0, top: 0, width: 72, height: 72, right: 72, bottom: 72, x: 0, y: 0, toJSON: () => ({}) });
      slider.dispatchEvent(new PointerEvent('pointerdown', { clientX: 60, clientY: 36, pointerId: 1, bubbles: true }));
      await waitFor(() => expect(azimuth()).toBe('90'));

      expect(stack.closeTop(document.activeElement)).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally { ac.abort(); }
  });

  it('publishes ground and zones together and rejects a late rotation', async () => {
    let groundReady!: (ground: Float32Array<ArrayBuffer>) => void, sliceReady!: (slice: AirspaceSliceData) => void;
    const loadGround = vi.fn(async (_pts: readonly unknown[], _signal: AbortSignal) => Float32Array.of(500, 700));
    const loadSlice = mockSlice([]);
    const props = { loadGround, loadSlice };
    mount(props);
    await waitFor(() => expect(status()).toBe('0 zones · 20 km'));
    buttons('Altitude scale')[0]!.click();
    loadGround.mockImplementationOnce(() => new Promise(resolve => { groundReady = resolve; }));
    loadSlice.mockImplementationOnce(() => new Promise(resolve => { sliceReady = resolve; }));
    buttons('Azimuth presets')[0]!.click();
    const pending = () => {
      expect(status()).toBe('Loading…');
      expect(host.querySelector('.as-svg[data-loading]')).not.toBeNull();
      expect(host.querySelector('.airspace-terrain, .as-ring path')).toBeNull();
      expect(shelves()).toHaveLength(0);
    };
    await waitFor(() => expect(loadGround).toHaveBeenCalledTimes(2));
    pending();
    groundReady(Float32Array.of(4100, 3900));
    await waitFor(() => expect(loadSlice).toHaveBeenCalledTimes(2));
    pending();
    loadSlice.mockRejectedValueOnce(new Error('offline'));
    buttons('Azimuth presets')[1]!.click();
    await waitFor(() => expect(status()).toBe('Airspace unavailable'));
    expect(loadGround.mock.calls[1]![1].aborted).toBe(true);
    sliceReady(await mockSlice()({ azimuthDeg: 0 }));
    await flush();
    expect(status()).toBe('Airspace unavailable');
    expect(shelves()).toHaveLength(0);
    loadSlice.mockResolvedValueOnce(await mockSlice()({ azimuthDeg: 0 }));
    buttons('Azimuth presets')[0]!.click();
    await waitFor(() => expect(shelves()).toHaveLength(3));
    expect(pressed(buttons('Altitude scale'))).toEqual([true, false, false]);
    shelves()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(pressed(shelves())[0]).toBe(true);
    loadSlice.mockResolvedValueOnce(await mockSlice()({ azimuthDeg: 0 }));
    mount({ ...props, levels: [{ pressureHpa: 900, heightM: 960 }] });
    pending();
    await waitFor(() => expect(pressed(shelves())).toEqual([false, false, false]));
  });

  it('auto-starts on FL250 when terrain exceeds 3,000 m MSL', async () => {
    mount({ elevationM: 3200, loadSlice: mockSlice([]) as never, loadGround: vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(3400)) as never });
    await flush();
    expect(pressed(buttons('Altitude scale'))).toEqual([false, false, true]);
  });

  it('breaks terrain silhouette across NaN DEM gaps, hatches terrainMissing AGL shelves, and handles offline slice rejection', async () => {
    const aglMissing: SliceShelf = {
      id: 'agl-1', kind: 'nogo', cls: '', name: 'R 99', shortName: 'R 99',
      limitsText: '500ft AGL–1000ft AGL', fromM: 2000, toM: 6000, floorM: null, ceilingM: null, lateralDistM: 2000, terrainMissing: true
    };
    const loadGround = vi.fn(async (pts: readonly unknown[]) => {
      const arr = new Float32Array(pts.length).fill(700);
      for (let i = 60; i < 100; i++) arr[i] = NaN;
      return arr;
    });
    mount({ elevationM: 700, loadSlice: mockSlice([aglMissing]) as never, loadGround: loadGround as never });
    await waitFor(() => expect(shelves()).toHaveLength(1));
    const d = host.querySelector('.airspace-terrain')?.getAttribute('d') ?? '';
    // Two disconnected subpaths (two `M` commands) across the NaN gap, never one flat plateau.
    expect(d.match(/M/g)?.length).toBe(2);
    expect(shelves()[0]!.hasAttribute('data-terrain-missing')).toBe(true);

    // Offline slice rejection renders 'Airspace unavailable' instead of staying on 'Loading…'.
    mount({ at: { lat: 46.0, lon: 6.2 }, elevationM: 700, loadSlice: vi.fn(async () => { throw new Error('offline'); }) as never, loadGround: loadGround as never });
    await waitFor(() => expect(status()).toBe('Airspace unavailable'));
  });

  it('counts a split zone once and exposes clipped zones and narrow segments', async () => {
    const split = { ...SHELVES[0]!, fromM: 4000, toM: 4100 };
    mount({ loadSlice: mockSlice([...SHELVES, split, { ...SHELVES[1]!, id: 'upper', floorM: 3600, ceilingM: 4700 }]) as never });
    await waitFor(() => expect(status()).toBe('4 zones · 20 km'));
    const low = buttons('Altitude scale')[0]!;
    expect(low.textContent).toBe('10k ft');
    low.click();
    await waitFor(() => expect(status()).toBe('3/4 zones · 20 km'));
    const select = host.querySelector('select')!;
    select.value = select.options[4]!.value;
    select.dispatchEvent(new Event('change'));
    await waitFor(() => expect(pressed(shelves())).toEqual([false, false, false, true]));
  });

  it('starts the height axis under the lowest terrain and draws nothing below the plot floor', async () => {
    const tickLabels = () => [...host.querySelectorAll('svg[role="group"] > g > text')].map(el => el.textContent);
    // The axis stays hidden until the ground that sets its floor arrives.
    mount({ elevationM: 1300, loadGround: vi.fn(() => new Promise(() => {})) as never });
    await flush();
    expect(host.querySelector('svg[role="group"]')!.hasAttribute('data-loading')).toBe(true);
    mount({ elevationM: 1300, liftMslM: 2600, loadGround: vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(1150)) as never });
    // The 762 m valley RMZ lies wholly under the 1 km chart floor.
    await waitFor(() => expect(shelves().map(s => s.dataset.shelfId)).toEqual(['ctr-1', 'r-42']));
    expect(host.querySelector('svg[role="group"]')!.hasAttribute('data-loading')).toBe(false);
    expect(tickLabels()[0]).toBe('1 km');
    // A surface floor and a floor under the chart floor end on the plot floor; the ground covers them.
    for (const rect of shelves()) expect(Number(rect.getAttribute('y')) + Number(rect.getAttribute('height'))).toBeLessThanOrEqual(178);
    expect(host.querySelector('.airspace-terrain')!.getAttribute('fill')).not.toContain('transparent');
  });

  it('labels cloud base as Base (never CB) and dry top of lift as TOL', async () => {
    const labels = () => [...host.querySelectorAll('svg text')].map(el => el.textContent);
    mount({ cloudBase: true, loadSlice: mockSlice([]) as never });
    await flush();
    expect(labels()).toContain('Base');
    expect(labels()).not.toContain('CB');
    expect(labels()).not.toContain('TOL');
    mount({ cloudBase: false, loadSlice: mockSlice([]) as never });
    await flush();
    expect(labels()).toContain('TOL');
    expect(labels()).not.toContain('Base');
  });

  it('draws conditional/caution (danger) shelves and footprints in violet dashed style with a warn glyph in the strip', async () => {
    const dropzone = {
      id: 'pje-1', kind: 'danger' as const, cls: '', name: 'PARACHUTING SKYDIVE', shortName: 'PARACHUTING SKYDIVE',
      limitsText: 'SFC–FL150', fromM: -2000, toM: 2000, floorM: null, ceilingM: 4500, lateralDistM: 0
    };
    const loadSlice = vi.fn(async () => ({
      radiusM: 20_000, azimuthDeg: 90, shelves: [dropzone],
      footprints: [{ id: 'pje-1', kind: 'danger' as const, rings: [[[-2, -2], [2, -2], [2, 2], [-2, 2]]] }],
      tileFailed: false
    }));
    mount({ loadSlice: loadSlice as never });
    await waitFor(() => expect(shelves()).toHaveLength(1));
    const shelf = shelves()[0]!;
    expect(shelf.getAttribute('stroke')).toBe('#6d28d9');
    expect(shelf.getAttribute('stroke-dasharray')).toBe('5 3');
    expect(shelf.getAttribute('aria-label')).toContain('Caution PARACHUTING SKYDIVE');
    const footprint = host.querySelector('.as-ring path')!;
    expect(footprint.getAttribute('stroke')).toBe('#6d28d9');
    expect(footprint.getAttribute('stroke-dasharray')).toBe('2 1.5');
    shelf.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(host.querySelector('[role="status"] .as-caution-icon svg')).not.toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Caution PARACHUTING SKYDIVE');
    expect(host.querySelectorAll('select option')[1]?.textContent).toContain('Caution PARACHUTING SKYDIVE');
  });
});
