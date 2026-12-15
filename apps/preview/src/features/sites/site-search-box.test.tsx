import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit, type LaunchFit } from './launch-fit';
import type { SiteHit } from './site-search';
import { SiteSearch } from './site-search-box';

it('aligns search placeholder and aria-label for launches, towns, and coordinates', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const onOpen = vi.fn();
  const town: SiteHit = { name: 'Annecy', lat: 45.9, lon: 6.117, region: 'Haute-Savoie', country: 'FR', distanceM: 2500, bearing: 320, place: true };
  try {
    render(
      <SiteSearch
        units="metric"
        disabled={false}
        onPrepare={vi.fn(async () => true)}
        onFind={vi.fn(() => [{ title: 'Places', hits: [town] }])}
        onMarks={vi.fn(() => ({ hour: '13:00', mark: () => FIT_ON }))}
        onLocate={vi.fn()}
        onOpen={onOpen}
      />,
      host
    );
    const opener = host.querySelector<HTMLButtonElement>('#site-search-open')!;
    expect(opener.getAttribute('aria-label')).toBe('Search launches, towns, or coordinates');
    opener.click();
    await vi.waitFor(() => {
      const input = host.querySelector<HTMLInputElement>('input[type="search"]');
      expect(input?.placeholder).toBe('Launch, town, or coordinates');
      expect(input?.getAttribute('aria-label')).toBe('Search launches, towns, or coordinates');
      expect(host.querySelector('#site-search-results')?.getAttribute('aria-label')).toBe('Launches and places');
    });
    const option = host.querySelector<HTMLButtonElement>('#site-result-0')!;
    expect(option.querySelector('.site-result-mark')).toBeNull();
    option.click();
    expect(onOpen).toHaveBeenCalledWith(town);
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('shows an aligned empty-state message when no launch or place matches', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  try {
    render(
      <SiteSearch
        units="metric"
        disabled={false}
        onPrepare={vi.fn(async () => true)}
        onFind={vi.fn(() => [])}
        onMarks={vi.fn(() => null)}
        onLocate={vi.fn()}
        onOpen={vi.fn()}
      />,
      host
    );
    host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
    await vi.waitFor(() => {
      const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
      expect(input).not.toBeNull();
      input.value = 'nowhere-xyz';
      input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    });
    await vi.waitFor(() => {
      const status = host.querySelector<HTMLParagraphElement>('.site-search-none')!;
      expect(status.hidden).toBe(false);
      expect(status.textContent).toBe('No launch or place found');
    });
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});

it('shared FIT_CROSS ring uses neutral Check accessible text', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const sw = (2 << 10) | (1 << 8) | (1 << 12); // SW good (225°), S and W possible (45° cross)
  const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });
  const calm = at(10, 225);
  const cases: readonly { name: string; fit: LaunchFit; mark: string | null; words: string | null }[] = [
    { name: 'Missing gust', fit: launchFit({ wind: sw }, at(15, 225), calm, null), mark: 'cross', words: 'Check' },
    { name: 'Gust 32', fit: launchFit({ wind: sw }, at(15, 225), calm, 32), mark: 'cross', words: 'Check' },
    { name: 'Estimated', fit: launchFit({ wind: sw, windEstimated: true }, at(15, 225), calm, 15), mark: 'cross', words: 'Check' },
    { name: 'Cross 45', fit: launchFit({ wind: sw }, at(15, 270), calm, 15), mark: 'cross', words: 'Check' },
    { name: 'On sector', fit: launchFit({ wind: sw }, at(15, 225), calm, 15), mark: 'on', words: 'Wind on' },
    { name: 'Off sector', fit: launchFit({ wind: sw }, at(15, 45), calm, 15), mark: 'off', words: 'Wind off' },
    { name: 'No aloft', fit: launchFit({ wind: sw }, at(15, 225), null, 15), mark: null, words: null },
  ];
  expect(cases.map(c => c.fit)).toEqual([FIT_CROSS, FIT_CROSS, FIT_CROSS, FIT_CROSS, FIT_ON, FIT_OFF, FIT_PLAIN]);
  const hits: SiteHit[] = cases.map((c, index) => ({
    name: c.name, lat: 45 + index * 0.01, lon: 6, distanceM: 1000, bearing: 0,
  }));
  const fitByLat = new Map(cases.map((c, index) => [hits[index]!.lat, c.fit]));
  try {
    render(
      <SiteSearch
        units="metric"
        disabled={false}
        onPrepare={vi.fn(async () => true)}
        onFind={() => [{ title: 'Nearby', hits }]}
        onMarks={() => ({ hour: '13:00', mark: site => fitByLat.get(site.lat) ?? FIT_PLAIN })}
        onLocate={vi.fn()}
        onOpen={vi.fn()}
      />,
      host
    );
    host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
    await vi.waitFor(() => {
      expect(host.querySelectorAll('#site-search-results .site-result-mark')).toHaveLength(cases.length);
    });
    cases.forEach((c, index) => {
      const option = host.querySelector<HTMLButtonElement>(`#site-result-${index}`)!;
      const ring = option.querySelector<HTMLSpanElement>('.site-result-mark')!;
      const sr = option.querySelector<HTMLSpanElement>('.sr-only');
      expect(ring.getAttribute('data-mark')).toBe(c.mark);
      expect(ring.getAttribute('title')).toBe(c.words ? `${c.words} · 13:00` : null);
      expect(sr?.textContent ?? null).toBe(c.words ? `, ${c.words},` : null);
    });
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});
