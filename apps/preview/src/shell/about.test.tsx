// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { versionsWith } from '@av/versions';
import { renderToString } from 'preact-render-to-string';
import { createStartup } from '../app/startup';
import { createPreviewStore } from '../stores/app-store';
import { About, type ReportView } from '../features/controls/about';
import { SettingsSheet } from './sheets';

const settingsCommands = () => ({
  setUnits: vi.fn(), setTheme: vi.fn(), setWindgramTheme: vi.fn(), togglePacks: vi.fn(), clearLocationData: vi.fn(), hint: vi.fn()
});

const release = vi.hoisted(() => ({ tag: '' }));
vi.mock('../features/airspace/airspace-release', () => ({
  get AIRSPACE_TAG() { return release.tag; },
  AIRSPACE_MIN_ZOOM: 7
}));

describe('About', () => {
  let host: HTMLElement;
  let meta: HTMLMetaElement;

  beforeEach(() => {
    release.tag = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    meta = document.createElement('meta');
    meta.name = 'build-deployment';
    meta.content = 'deadbeef';
    document.head.appendChild(meta);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    render(null, host);
    host.remove();
    meta.remove();
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['', null],
    ['airspace-local', 'openAIP (CC BY-NC 4.0)'],
    ['airspace-2026-12-14-7', 'openAIP (CC BY-NC 4.0), 2026-12-14']
  ])('credits the configured airspace release %s', (tag, expected) => {
    release.tag = tag;
    render(<About view={() => ({ model: null, run: null, time: null })} />, host);
    expect(host.querySelector('a[href="https://www.openaip.net/"]')?.parentElement?.textContent ?? null).toBe(expected);
  });

  function reportParams(label: 'Report bug' | 'Report forecast', view: ReportView) {
    render(<About view={() => view} />, host);
    const anchor = Array.from(host.querySelectorAll<HTMLAnchorElement>('.about-links a')).find(a => a.textContent === label);
    expect(anchor).toBeDefined();
    anchor!.dispatchEvent(new Event('focus'));
    const issueUrl = new URL(anchor!.href);
    const embeddedLink = new URL(issueUrl.searchParams.get('link')!);
    return { issueUrl, embeddedLink, query: Object.fromEntries(embeddedLink.searchParams) };
  }

  it('credits Copernicus DEM GLO-90/30 and links /THIRD_PARTY_NOTICES.txt', () => {
    const html = renderToString(<About view={() => ({ model: null, run: null, time: null })} />);
    expect(html).toContain('Copernicus DEM GLO-90/30');
    expect(html).toContain('href="https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM"');
    expect(html).toContain('href="/THIRD_PARTY_NOTICES.txt"');
  });

  it('strips location, site, route, and non-allowlisted params from Report bug while retaining allowlisted state', () => {
    window.history.replaceState(
      null,
      '',
      '/?model=gfs&run=2026121400&t=2026-12-14T12:00:00Z&lat=45.8140&lon=6.2470&z=10.5&layer=bl-w&ref=msl&units=imperial&theme=topo&site=Home+Launch&route=abcd&routeAt=2026-12-14T13:00:00Z&routeSpeed=30&clouds=1&extra=secret#frag'
    );

    const { issueUrl, embeddedLink, query } = reportParams('Report bug', {
      model: 'icon-eu',
      run: '2026121406',
      time: '2026-12-14T15:00:00Z'
    });

    expect(issueUrl.origin + issueUrl.pathname).toBe('https://github.com/avlayers/av-layers/issues/new');
    expect(issueUrl.searchParams.get('template')).toBe('bug.yml');
    expect(issueUrl.searchParams.get('version')).toBe('deadbeef');
    expect(embeddedLink.hash).toBe('');
    expect(query).toEqual({
      model: 'icon-eu',
      run: '2026121406',
      t: '2026-12-14T15:00:00Z',
      layer: 'bl-w',
      ref: 'msl',
      units: 'imperial',
      theme: 'topo'
    });
  });

  it('uses the open point at map precision only in forecast reports', () => {
    window.history.replaceState(null, '', '/?lat=45.8140&lon=6.2470&z=10.5&site=Home+Launch&route=abcd&place=Home#track');
    const view = { model: null, run: null, time: null, point: { lat: 0, lon: -122.019876 } };
    expect(reportParams('Report forecast', view).query).toEqual({ lat: '0.0000', lon: '-122.0199', z: '10.5' });
    expect(reportParams('Report bug', view).query).toEqual({});
  });

  it('reads the active forecast at the press, including after the point closes', async () => {
    window.history.replaceState(null, '', '/?lat=45.8140&lon=6.2470&site=Home&route=abcd');
    const store = createPreviewStore(createStartup('', null, false).initial);
    render(<SettingsSheet view={store.view} commands={settingsCommands()} versions={[]} onClose={() => undefined} onGuide={() => undefined} onHelp={() => undefined} />, host);
    host.querySelector<HTMLDetailsElement>('.more-about')!.open = true;
    const report = await vi.waitFor(() => {
      const anchor = host.querySelector<HTMLAnchorElement>('.about-links a');
      if (!anchor) throw new Error('Waiting for About');
      return anchor;
    }, { interval: 1 });
    const read = () => {
      report.dispatchEvent(new Event('focus'));
      return Object.fromEntries(new URL(new URL(report.href).searchParams.get('link')!).searchParams);
    };
    store.writer.point({ open: true, at: { lat: 45.84789, lon: 6.24563 }, location: 'Home' });
    expect(read()).toEqual({ lat: '45.8479', lon: '6.2456' });
    store.writer.point({ open: false });
    expect(read()).toEqual({ lat: '45.8140', lon: '6.2470' });
  });

  it('lists the versions of the deploy, and opens this view in another one', () => {
    window.history.replaceState(null, '', '/?lat=45.8140&lon=6.2470');
    const versions = versionsWith('v1');
    const assign = vi.spyOn(location, 'assign').mockImplementation(() => {});
    const store = createPreviewStore(createStartup('', null, false).initial);
    render(<SettingsSheet view={store.view} commands={settingsCommands()} versions={versions} onClose={() => undefined} onGuide={() => undefined} onHelp={() => undefined} />, host);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Version"] button')];
    expect(buttons.map(button => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([['v1', 'true'], ['v2', 'false']]);
    buttons[1]!.click();
    expect(assign).toHaveBeenCalledWith('/v2/?lat=45.8140&lon=6.2470');
  });

  it('keeps the map centre without an open point and omits site, route, and non-allowlisted params', () => {
    window.history.replaceState(
      null,
      '',
      '/?model=gfs&run=2026121400&t=2026-12-14T12:00:00Z&lat=45.8140&lon=6.2470&z=10.5&layer=bl-w&ref=msl&units=imperial&theme=topo&site=Home+Launch&route=abcd&routeAt=2026-12-14T13:00:00Z&clouds=1#frag'
    );

    const { issueUrl, embeddedLink, query } = reportParams('Report forecast', {
      model: 'icon-eu',
      run: '2026121406',
      time: '2026-12-14T15:00:00Z'
    });

    expect(issueUrl.searchParams.get('template')).toBe('forecast.yml');
    expect(issueUrl.searchParams.get('version')).toBe('deadbeef');
    expect(embeddedLink.hash).toBe('');
    expect(query).toEqual({
      lat: '45.8140',
      lon: '6.2470',
      z: '10.5',
      model: 'icon-eu',
      run: '2026121406',
      t: '2026-12-14T15:00:00Z',
      layer: 'bl-w',
      ref: 'msl'
    });
  });

  it('keeps URL model/run/t when ReportView fields are null and preserves zero coordinates on forecast reports', () => {
    window.history.replaceState(
      null,
      '',
      '/?model=gfs&run=2026121400&t=2026-12-14T12:00:00Z&lat=0&lon=0&z=0&site=45.8,6.2&route=abcd'
    );

    const bug = reportParams('Report bug', { model: null, run: null, time: null });
    expect(bug.query).toEqual({
      model: 'gfs',
      run: '2026121400',
      t: '2026-12-14T12:00:00Z'
    });

    const forecast = reportParams('Report forecast', { model: null, run: null, time: null });
    expect(forecast.query).toEqual({
      lat: '0',
      lon: '0',
      z: '0',
      model: 'gfs',
      run: '2026121400',
      t: '2026-12-14T12:00:00Z'
    });
  });

  it('names what is counted and what stays on the device', () => {
    render(<About view={() => ({ model: null, run: null, time: null })} />, host);
    const rows = [...host.querySelectorAll('.about-sources dt')].map(term => `${term.textContent}: ${term.nextElementSibling?.textContent}`);
    expect(rows).toEqual(expect.arrayContaining([
      'Privacy: No cookies · No ad tracking',
      'Location: Saved on device',
      'Visits: Cloudflare Web Analytics',
      'Errors: Counts, browser and message',
      'Contact: contact@windmark.app'
    ]));
    expect(host.querySelector('.about-sources a[href="mailto:contact@windmark.app"]')).not.toBeNull();
  });

  it('offers a clear location data action beside Location and confirms when clicked', async () => {
    const onClearLocation = vi.fn();
    render(<About view={() => ({ model: null, run: null, time: null })} onClearLocation={onClearLocation} />, host);
    const button = host.querySelector<HTMLButtonElement>('.about-clear');
    expect(button?.textContent).toBe('Clear location data');
    button!.click();
    await Promise.resolve();
    expect(onClearLocation).toHaveBeenCalledTimes(1);
    expect(button!.textContent).toBe('Cleared');
  });
});
