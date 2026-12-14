import { describe, expect, it } from 'vitest';
import { previewQuery } from '../navigation/url-state';
import { pointLaunchHref } from '../point/point-card';
import { launchSpotUrl } from './launch-link';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, parseLaunchRoute } from './launch-route';

function splitUrl(url: string): [pathname: string, search: string] {
  const idx = url.indexOf('?');
  return idx < 0 ? [url, ''] : [url.slice(0, idx), url.slice(idx)];
}

describe('launch-route', () => {
  it('parses directory routes with country, query and display params', () => {
    expect(parseLaunchRoute('/launches', '?country=us&q=blanchard&theme=classic&wg=navy&units=imperial')).toMatchObject({
      kind: 'directory',
      slug: null,
      spot: null,
      country: 'US',
      query: 'blanchard',
      run: null,
      theme: 'classic',
      wgTheme: 'navy',
      units: 'imperial'
    });
  });

  it('parses named launch slugs, coordinate fallback slugs and multi-segment misses', () => {
    expect(parseLaunchRoute('/launches/nz-otago-coronet-peak', '?model=gfs&run=20261208T120000Z-abc&ref=msl&span=1d&t=2026-12-08T15:00:00Z')).toMatchObject({
      kind: 'launch',
      slug: 'nz-otago-coronet-peak',
      spot: null,
      model: 'gfs',
      run: '20261208T120000Z-abc',
      reference: 'msl',
      validTime: '2026-12-08T15:00:00.000Z',
      span: '1d'
    });
    expect(parseLaunchRoute('/launches/@-44.09680,171.00610', '')).toMatchObject({
      kind: 'launch',
      slug: '@-44.09680,171.00610',
      spot: { lat: -44.0968, lon: 171.0061 },
      run: null,
      validTime: null
    });
    expect(parseLaunchRoute('/launches/a/b', '')).toMatchObject({
      kind: 'launch',
      slug: 'a/b',
      spot: null
    });
    expect(parseLaunchRoute('/launches/%E0%A4%A', '')).toMatchObject({
      kind: 'launch',
      slug: '%E0%A4%A',
      spot: null
    });
  });

  it('drops run without a concrete model and rejects malformed run or validTime params', () => {
    expect(parseLaunchRoute('/launches/us-washington-blanchard', '?model=auto&run=20261208T120000Z-abc&t=not-a-date')).toMatchObject({
      model: 'auto',
      run: null,
      validTime: null
    });
    expect(parseLaunchRoute('/launches/us-washington-blanchard', '?run=20261208T120000Z-abc')).toMatchObject({
      model: null,
      run: null
    });
    expect(parseLaunchRoute('/launches/us-washington-blanchard', '?model=gfs&run=bad/run')).toMatchObject({
      model: 'gfs',
      run: null
    });
    expect(launchSpotUrl({ lat: 48.613, lon: -122.421 }, { model: 'auto', run: '20261208T120000Z-abc' }))
      .toBe('/launches/@48.61300,-122.42100');
  });

  it('serializes launch, directory, spot and map URLs cleanly', () => {
    expect(launchPageUrl('us-washington-blanchard', { theme: 'classic', units: 'imperial', span: '1d' }))
      .toBe('/launches/us-washington-blanchard?span=1d&theme=classic&units=imperial');
    expect(launchPageUrl({ lat: -44.0968, lon: 171.0061 })).toBe('/launches/@-44.09680,171.00610');
    expect(launchSpotUrl({ lat: -44.0968, lon: 190.25 }, { units: 'imperial' }))
      .toBe('/launches/@-44.09680,-169.75000?units=imperial');
    expect(launchDirectoryUrl({ country: 'us', theme: 'slate' })).toBe('/launches?country=US&theme=slate');
    expect(mapUrlForLaunch({ lat: -44.0968, lon: 171.0061 }, { model: 'auto', reference: 'agl', theme: 'classic', units: 'metric' }))
      .toBe('/?model=auto&ref=agl&lat=-44.0968&lon=171.0061&z=12&theme=classic&units=metric&site=-44.09680,171.00610');
  });

  it('round-trips map -> launch -> map for latest links with resolved model and UTC validTime', () => {
    const point = { lat: 45.814, lon: 6.247 };
    const validTime = '2026-07-15T14:00:00.000Z';
    const launchUrl = launchSpotUrl(point, {
      model: 'icon-eu',
      run: null,
      reference: 'msl',
      validTime,
      theme: 'classic',
      wgTheme: 'navy',
      units: 'imperial'
    });
    expect(launchUrl).not.toContain('run=');

    const route = parseLaunchRoute(...splitUrl(launchUrl));
    expect(route).toMatchObject({
      kind: 'launch',
      spot: point,
      model: 'icon-eu',
      run: null,
      reference: 'msl',
      validTime,
      theme: 'classic',
      wgTheme: 'navy',
      units: 'imperial'
    });

    const backToMap = mapUrlForLaunch(route.spot!, {
      model: route.model!,
      run: route.run,
      reference: route.reference,
      validTime: route.validTime,
      theme: route.theme!,
      units: route.units!
    });
    expect(previewQuery(splitUrl(backToMap)[1], false)).toMatchObject({
      model: 'icon-eu',
      run: null,
      reference: 'msl',
      validTime,
      theme: 'classic',
      units: 'imperial',
      site: point
    });
  });

  it('round-trips map -> launch -> map for pinned briefing links with optional run', () => {
    const point = { lat: 48.613, lon: -122.421 };
    const run = '20261208T120000Z-00000000-0000-0000-0000-000000000001';
    const validTime = '2026-12-08T21:00:00.000Z';
    const launchUrl = launchSpotUrl(point, {
      model: 'gfs',
      run,
      reference: 'agl',
      validTime,
      theme: 'stone',
      wgTheme: 'paper',
      units: 'metric'
    });
    expect(launchUrl).toContain(`run=${run}`);

    const route = parseLaunchRoute(...splitUrl(launchUrl));
    expect(route).toMatchObject({
      kind: 'launch',
      spot: point,
      model: 'gfs',
      run,
      reference: 'agl',
      validTime
    });

    const backToMap = mapUrlForLaunch(route.spot!, {
      model: route.model!,
      run: route.run,
      reference: route.reference,
      validTime: route.validTime,
      theme: 'stone',
      units: 'metric'
    });
    expect(previewQuery(splitUrl(backToMap)[1], false)).toMatchObject({
      model: 'gfs',
      run,
      reference: 'agl',
      validTime,
      site: point
    });
  });

  it('preserves distinct UTC instants across a DST repeated local hour in map -> launch -> map round trips', () => {
    // 2026-11-01 in America/Los_Angeles: 01:00 occurs twice (PDT UTC-7 -> 08:00Z, PST UTC-8 -> 09:00Z)
    const point = { lat: 48.613, lon: -122.421 };
    const firstHourInput = '2026-11-01T01:00:00-07:00';
    const secondHourInput = '2026-11-01T01:00:00-08:00';

    const firstLaunch = launchSpotUrl(point, { model: 'gfs', validTime: firstHourInput });
    const secondLaunch = launchSpotUrl(point, { model: 'gfs', validTime: secondHourInput });
    expect(firstLaunch).not.toBe(secondLaunch);

    const firstRoute = parseLaunchRoute(...splitUrl(firstLaunch));
    const secondRoute = parseLaunchRoute(...splitUrl(secondLaunch));
    expect(firstRoute.validTime).toBe('2026-11-01T08:00:00.000Z');
    expect(secondRoute.validTime).toBe('2026-11-01T09:00:00.000Z');
    expect(Date.parse(secondRoute.validTime!) - Date.parse(firstRoute.validTime!)).toBe(3_600_000);

    const firstMap = previewQuery(splitUrl(mapUrlForLaunch(point, {
      model: firstRoute.model!,
      reference: firstRoute.reference,
      validTime: firstRoute.validTime,
      theme: 'stone',
      units: 'metric'
    }))[1], false);
    const secondMap = previewQuery(splitUrl(mapUrlForLaunch(point, {
      model: secondRoute.model!,
      reference: secondRoute.reference,
      validTime: secondRoute.validTime,
      theme: 'stone',
      units: 'metric'
    }))[1], false);
    expect(firstMap.validTime).toBe('2026-11-01T08:00:00.000Z');
    expect(secondMap.validTime).toBe('2026-11-01T09:00:00.000Z');
  });

  it('builds point launch links with resolved model, UTC validTime, and optional pinned run', () => {
    const site = { lat: 45.814, lon: 6.247 };
    const build = {
      manifest: {
        model: 'icon-eu',
        buildId: '20261214T000000Z-abc',
        frames: [{ id: 'f006', validTime: '2026-12-14T14:00:00Z' }]
      }
    } as never;
    const baseIntent = {
      model: 'auto',
      reference: 'msl',
      theme: 'classic',
      windgramTheme: 'navy',
      units: 'imperial',
      requestedTime: null,
      requestedRun: null
    } as never;

    // Latest mode with Auto resolved to icon-eu: carries resolved model + UTC validTime, omits run
    const latestHref = pointLaunchHref(
      { open: true, location: 'Planfait', busy: false, status: '', wind: '', site, validMs: Date.parse('2026-12-14T15:00:00Z') },
      { build, selectedFrame: 'f006' } as never,
      baseIntent
    )!;
    expect(parseLaunchRoute(...splitUrl(latestHref))).toMatchObject({
      spot: site,
      model: 'icon-eu',
      run: null,
      reference: 'msl',
      validTime: '2026-12-14T15:00:00.000Z',
      theme: 'classic',
      wgTheme: 'navy',
      units: 'imperial'
    });

    // Pinned run mode while point.validMs is still loading: falls back to selectedFrame validTime and keeps run
    const pinnedHref = pointLaunchHref(
      { open: true, location: 'Planfait', busy: true, status: '', wind: '', site, validMs: null },
      { build, selectedFrame: 'f006' } as never,
      { ...(baseIntent as object), model: 'icon-eu', requestedRun: '20261214T000000Z-abc' } as never
    )!;
    expect(parseLaunchRoute(...splitUrl(pinnedHref))).toMatchObject({
      spot: site,
      model: 'icon-eu',
      run: '20261214T000000Z-abc',
      validTime: '2026-12-14T14:00:00.000Z'
    });
  });
});
