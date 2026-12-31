// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reset } from '@av/state';

const TILES = 'https://tiles.test/v1/satellite/{mode}/{z}/{x}/{y}';

let host: HTMLElement;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', () => 0);
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  reset();
});

it('lists licence links, modification notices, and imagery sources in view', async () => {
  vi.stubEnv('VITE_SATELLITE_TILES', TILES);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        tileSize: 256,
        maxZoom: 19,
        sources: [
          {
            attribution:
              '<a href="https://www.linz.govt.nz/data/licensing-and-using-data/attributing-linz-data" target="_blank">CC BY 4.0 LINZ</a>'
          },
          { attribution: 'Esri, Maxar, Earthstar Geographics' },
          { attribution: 'Out of view', bounds: [[10, 46, 11, 47]] }
        ]
      })
    )
  );
  const { waitingFeed } = await import('@av/feed');
  const { connect, S } = await import('@av/state');
  connect(waitingFeed());
  const { Sources } = await import('./Sources.tsx');
  const { photoNow } = await import('../../map/photo.ts');
  Object.assign(S, { theme: 'sat', full: 'sources' });
  photoNow();
  await vi.advanceTimersByTimeAsync(0);

  render(<Sources />, host);

  const linkRow = (name: string) =>
    [...host.querySelectorAll<HTMLAnchorElement>('a.line')].find(
      el => el.querySelector('b')?.firstChild?.textContent === name
    );

  for (const name of ['DWD', 'MeteoSwiss']) {
    const row = linkRow(name);
    expect(row, name).toBeDefined();
    expect(row!.textContent).toContain('modified');
    expect(row!.getAttribute('href')).toContain('creativecommons.org/licenses/by/4.0');
  }

  const eccc = linkRow('ECCC');
  expect(eccc).toBeDefined();
  expect(eccc!.textContent).toContain('Data Servers End-use Licence');
  expect(eccc!.getAttribute('href')).toBe('https://eccc-msc.github.io/open-data/en/licence/');

  const linz = linkRow('CC BY 4.0 LINZ');
  expect(linz).toBeDefined();
  expect(linz!.getAttribute('href')).toBe(
    'https://www.linz.govt.nz/data/licensing-and-using-data/attributing-linz-data'
  );

  const lines = [...host.querySelectorAll('.line')].map(el => el.textContent ?? '');
  expect(lines.some(text => text.includes('Esri, Maxar, Earthstar Geographics'))).toBe(true);
  expect(lines.some(text => text.includes('Out of view'))).toBe(false);
});
