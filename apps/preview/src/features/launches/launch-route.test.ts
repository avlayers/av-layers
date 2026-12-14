import { describe, expect, it } from 'vitest';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, parseLaunchRoute } from './launch-route';

describe('launch-route', () => {
  it('parses directory routes with country, query and display params', () => {
    expect(parseLaunchRoute('/launches', '?country=us&q=blanchard&theme=classic&wg=navy&units=imperial')).toMatchObject({
      kind: 'directory',
      slug: null,
      spot: null,
      country: 'US',
      query: 'blanchard',
      theme: 'classic',
      wgTheme: 'navy',
      units: 'imperial'
    });
  });

  it('parses named launch slugs and coordinate fallback slugs', () => {
    expect(parseLaunchRoute('/launches/nz-otago-coronet-peak', '?model=gfs&ref=msl&span=1d')).toMatchObject({
      kind: 'launch',
      slug: 'nz-otago-coronet-peak',
      spot: null,
      model: 'gfs',
      reference: 'msl',
      span: '1d'
    });
    expect(parseLaunchRoute('/launches/@-44.09680,171.00610', '')).toMatchObject({
      kind: 'launch',
      slug: '@-44.09680,171.00610',
      spot: { lat: -44.0968, lon: 171.0061 }
    });
  });

  it('serializes launch, directory and map URLs cleanly', () => {
    expect(launchPageUrl('us-washington-blanchard', { theme: 'classic', units: 'imperial', span: '1d' }))
      .toBe('/launches/us-washington-blanchard?span=1d&theme=classic&units=imperial');
    expect(launchPageUrl({ lat: -44.0968, lon: 171.0061 })).toBe('/launches/@-44.09680,171.00610');
    expect(launchDirectoryUrl({ country: 'us', theme: 'slate' })).toBe('/launches?country=US&theme=slate');
    expect(mapUrlForLaunch({ lat: -44.0968, lon: 171.0061 }, { model: 'auto', reference: 'agl', theme: 'classic', units: 'metric' }))
      .toBe('/?model=auto&ref=agl&lat=-44.0968&lon=171.0061&z=12&theme=classic&units=metric&site=-44.09680,171.00610');
  });
});
