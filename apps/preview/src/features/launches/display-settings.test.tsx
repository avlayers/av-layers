// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { SiteCatalog } from '../sites/site-catalog';
import { DisplaySettingsPopover } from './display-settings';
import { LaunchDirectory } from './launch-directory';
import { parseLaunchRoute } from './launch-route';

const airspaceRelease = vi.hoisted(() => ({ tag: '' }));

vi.mock('../airspace/airspace-release', () => ({
  get AIRSPACE_TAG() {
    return airspaceRelease.tag;
  },
  AIRSPACE_MIN_ZOOM: 7
}));

function assertCoreCredits(container: HTMLElement) {
  const credits = container.querySelector('.launch-display-credits');
  expect(credits).not.toBeNull();
  const text = credits!.textContent ?? '';
  expect(text).toContain('NOAA');
  expect(text).toContain('DWD (CC BY 4.0, modified)');
  expect(text).toContain('ECCC');
  expect(text).toContain('WRF');
  expect(text).toContain('Copernicus DEM GLO-90/30');
  expect(text).toContain('ParaglidingEarth (CC BY-SA 3.0)');
  expect(text).toContain('© OpenStreetMap contributors');

  const anchors = Array.from(credits!.querySelectorAll<HTMLAnchorElement>('a'));
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of anchors) {
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
  }

  const hrefs = anchors.map(a => a.getAttribute('href'));
  expect(hrefs).toEqual(expect.arrayContaining([
    'https://www.noaa.gov/',
    'https://opendata.dwd.de/',
    'https://creativecommons.org/licenses/by/4.0/',
    'https://eccc-msc.github.io/open-data/',
    'https://www2.mmm.ucar.edu/wrf/users/',
    'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
    'https://www.paragliding.earth/',
    'https://www.openstreetmap.org/copyright',
    'https://github.com/avlayers/av-layers',
    '/THIRD_PARTY_NOTICES.txt'
  ]));
}

describe('DisplaySettingsPopover and LaunchDirectory credits', () => {
  let host: HTMLElement;

  beforeEach(() => {
    airspaceRelease.tag = '';
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    render(null, host);
    host.remove();
  });

  it('credits forecast, terrain, sites, source and notices while omitting openAIP when AIRSPACE_TAG is empty', () => {
    render(
      <DisplaySettingsPopover
        theme="stone"
        wgTheme="paper"
        units="metric"
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={() => {}}
      />,
      host
    );

    assertCoreCredits(host);
    const credits = host.querySelector('.launch-display-credits')!;
    expect(credits.textContent).not.toContain('openAIP');
    expect(credits.querySelector('a[href="https://www.openaip.net/"]')).toBeNull();
  });

  it('supports independent base, wind, and climb units (m/s, ft/min; no knots or ft/s) with reset when mixed', () => {
    const onUnitsChange = vi.fn();
    render(
      <DisplaySettingsPopover
        theme="stone"
        wgTheme="paper"
        units={{ system: 'imperial', climb: 'm/s', wind: 'km/h' }}
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={onUnitsChange}
      />,
      host
    );

    const text = host.textContent ?? '';
    expect(text).not.toMatch(/\b(kt|knots|ft\/s)\b/i);
    const groupButtons = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${label}"] button`)];
    expect(groupButtons('Units').map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['km · m', 'false'], ['mi · ft', 'true']]);
    expect(groupButtons('Wind units').map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['km/h', 'true'], ['mph', 'false']]);
    expect(groupButtons('Climb units').map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['m/s', 'true'], ['ft/min', 'false']]);

    groupButtons('Climb units').find(b => b.textContent === 'ft/min')!.click();
    expect(onUnitsChange).toHaveBeenLastCalledWith({ system: 'imperial', wind: 'km/h' });

    const resetBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Reset');
    expect(resetBtn).toBeDefined();
    expect(resetBtn!.getAttribute('aria-label')).toBe('Reset wind and climb to mi · ft');
    resetBtn!.click();
    expect(onUnitsChange).toHaveBeenLastCalledWith({ system: 'imperial' });
    expect(document.activeElement?.textContent).toBe('mi · ft');
  });

  it('credits openAIP (CC BY-NC 4.0) with snapshot date when AIRSPACE_TAG is set', () => {
    airspaceRelease.tag = 'airspace-2026-12-14-7';
    render(
      <DisplaySettingsPopover
        theme="stone"
        wgTheme="paper"
        units="metric"
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={() => {}}
      />,
      host
    );

    assertCoreCredits(host);
    const credits = host.querySelector('.launch-display-credits')!;
    expect(credits.textContent).toContain('openAIP (CC BY-NC 4.0), 2026-12-14');
    expect(credits.querySelector('a[href="https://www.openaip.net/"]')).not.toBeNull();
  });

  it('exposes full credits and links inside LaunchDirectory (/launches)', () => {
    airspaceRelease.tag = 'airspace-2026-12-14-7';
    const catalog = new SiteCatalog(() => new Promise(() => {}));
    render(
      <LaunchDirectory
        catalog={catalog}
        savedPlaces={[]}
        route={parseLaunchRoute('/launches', '')}
        theme="stone"
        wgTheme="paper"
        units="metric"
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={() => {}}
        onNavigate={() => {}}
      />,
      host
    );

    assertCoreCredits(host);
    const credits = host.querySelector('.launch-display-credits')!;
    expect(credits.textContent).toContain('openAIP (CC BY-NC 4.0), 2026-12-14');
    expect(credits.querySelector('a[href="https://www.openaip.net/"]')).not.toBeNull();
  });
});
