import { render } from 'preact';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import { createDismissStack } from '../../app/dismiss-stack';
import type { AirspaceSliceData, SliceShelf } from './airspace-query';
import { AirspaceInspector } from './airspace-inspector';
import {
  altitudeTicks, azimuthAxisLabels, defaultAirspaceScale, formatShelfStrip, terrainMaxM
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

  it('formats 1-line cockpit strip with class, equipment, limits, and lateral distance', () => {
    expect(formatShelfStrip(SHELVES[0]!, 'metric')).toBe('[D] CTR ANNECY · SFC–4000ft · 0 km');
    expect(formatShelfStrip(SHELVES[1]!, 'metric')).toBe('R 42 · 500ft AGL–3000ft · 3.2 km');
    expect(formatShelfStrip(SHELVES[1]!, 'imperial')).toBe('R 42 · 500ft AGL–3000ft · 2.0 mi');
    expect(formatShelfStrip(SHELVES[2]!, 'metric')).toBe('[G] RMZ VALLEY · SFC–2500ft · 6.0 km');
  });

  it('produces cardinal axis labels and altitude ticks', () => {
    expect(azimuthAxisLabels(90)).toEqual({ left: 'W', right: 'E', label: '090°' });
    expect(azimuthAxisLabels(0)).toEqual({ left: 'S', right: 'N', label: '000°' });
    expect(altitudeTicks('fl180', 'metric').at(-1)).toEqual({ m: 5500, label: 'FL180' });
    expect(altitudeTicks('fl250', 'imperial').at(-1)).toEqual({ m: 7620, label: 'FL250' });
  });
});

describe('AirspaceInspector component', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it('renders shelves, isolates on tap with cockpit strip, rotates via snap pills, and closes on dismiss-stack', async () => {
    const win = new Window(), prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ac = new AbortController();
    const stack = createDismissStack(document, ac.signal);
    const onClose = vi.fn();
    const loadSlice = mockSlice();
    const loadGround = vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(650));

    try {
      render(
        <AirspaceInspector
          at={{ lat: 45.9, lon: 6.1 }}
          title="Annecy"
          elevationM={950}
          liftMslM={2400}
          cloudBase={true}
          dryTopMslM={2800}
          windFromDeg={225}
          units="metric"
          theme="stone"
          onClose={onClose}
          loadSlice={loadSlice as never}
          loadGround={loadGround as never}
        />,
        host
      );
      await flush();

      // Default scale is FL180 for 950 m terrain.
      const pills = [...host.querySelectorAll<HTMLButtonElement>('.airspace-scale-pill')];
      expect(pills.map(p => p.textContent)).toEqual(['10k', 'FL180', 'FL250']);
      expect(pills[1]!.getAttribute('aria-pressed')).toBe('true');

      // Terrain silhouette, launch mark, cloud base label, and 3 shelves rendered.
      await vi.waitFor(() => {
        expect(host.querySelector('.airspace-terrain')).not.toBeNull();
        expect(host.querySelectorAll('.airspace-shelf')).toHaveLength(3);
      });
      expect(host.querySelector('.airspace-launch-mark')).not.toBeNull();
      expect(host.querySelector('.airspace-cloud-line')).not.toBeNull();
      const rects = [...host.querySelectorAll<SVGRectElement>('.airspace-shelf')];
      expect(host.querySelector('.airspace-strip')?.textContent).toBe('3 zones · 20 km');

      // Tapping a shelf isolates it and populates the 1-line cockpit strip.
      rects[1]!.dispatchEvent(new win.MouseEvent('click', { bubbles: true }) as unknown as Event);
      await flush();
      expect(rects[1]!.hasAttribute('data-selected')).toBe(true);
      expect(rects[0]!.hasAttribute('data-dim')).toBe(true);
      expect(host.querySelector('.airspace-strip')?.textContent).toBe('R 42 · 500ft AGL–3000ft · 3.2 km');

      // Tapping the same shelf again clears selection.
      rects[1]!.dispatchEvent(new win.MouseEvent('click', { bubbles: true }) as unknown as Event);
      await flush();
      expect(host.querySelector('.airspace-strip')?.textContent).toBe('3 zones · 20 km');

      // Switching scale to 10k updates aria-pressed.
      pills[0]!.click();
      await flush();
      expect(pills[0]!.getAttribute('aria-pressed')).toBe('true');
      expect(pills[1]!.getAttribute('aria-pressed')).toBe('false');

      // Snap buttons rotate azimuth: N–S -> 0°, Wind -> 225°.
      const snaps = [...host.querySelectorAll<HTMLButtonElement>('.airspace-snap')];
      expect(snaps.map(s => s.textContent)).toEqual(['N–S', 'E–W', 'Wind']);
      snaps[0]!.click();
      await vi.waitFor(() => {
        expect(host.querySelector('.airspace-compass-deg')?.textContent).toBe('000°');
        expect(loadSlice).toHaveBeenLastCalledWith(expect.objectContaining({ azimuthDeg: 0 }));
      });

      snaps[2]!.click();
      await vi.waitFor(() => {
        expect(host.querySelector('.airspace-compass-deg')?.textContent).toBe('225°');
        expect(loadSlice).toHaveBeenLastCalledWith(expect.objectContaining({ azimuthDeg: 225 }));
      });

      // Dismiss-stack Escape closes the inspector.
      expect(stack.closeTop(document.activeElement)).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      ac.abort();
      render(null, host);
      globalThis.document = prevDoc;
      void win.happyDOM.close();
    }
  });

  it('auto-starts on FL250 when terrain exceeds 3,000 m MSL', async () => {
    const win = new Window(), prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const loadSlice = mockSlice([]);
    const loadGround = vi.fn(async (pts: readonly unknown[]) => new Float32Array(pts.length).fill(3400));

    try {
      render(
        <AirspaceInspector
          at={{ lat: 45.8, lon: 6.9 }}
          title="Chamonix"
          elevationM={3200}
          liftMslM={4100}
          cloudBase={false}
          units="metric"
          theme="stone"
          onClose={() => {}}
          loadSlice={loadSlice as never}
          loadGround={loadGround as never}
        />,
        host
      );
      await flush();
      const pills = [...host.querySelectorAll<HTMLButtonElement>('.airspace-scale-pill')];
      expect(pills[2]!.textContent).toBe('FL250');
      expect(pills[2]!.getAttribute('aria-pressed')).toBe('true');
    } finally {
      render(null, host);
      globalThis.document = prevDoc;
      void win.happyDOM.close();
    }
  });
});
