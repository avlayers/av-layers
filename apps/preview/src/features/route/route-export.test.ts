import { describe, expect, it } from 'vitest';
import { qrSvg, taskFile, waypoints, xctrackCode } from './route-export';

const route = waypoints(
  [{ lat: -44.78412, lon: 168.25301, name: 'Coronet Peak <Launch>' }, { lat: -45.0, lon: 168.6 }, { lat: -44.9, lon: 168.1, name: 'Coronet Peak <Launch>' }],
  [1180.4, 230, 640]
);
const unknown = waypoints(route, [1180.4, Number.NaN, 640]);

describe('route waypoints', () => {
  it('names turnpoints after launches, uniquely, and rounds their ground', () => {
    expect(route.map(p => p.name)).toEqual(['Coronet Peak', 'TP02', 'TP03']);
    expect(route.map(p => p.altM)).toEqual([1180, 230, 640]);
    expect(route.map(p => p.altSource)).toEqual(['dem', 'dem', 'dem']);
  });

  it('keeps an unknown height unknown, never 0 m', () => {
    expect(unknown.map(p => p.altM)).toEqual([1180, null, 640]);
    expect(unknown.map(p => p.altSource)).toEqual(['dem', 'unknown', 'dem']);
    expect(xctrackCode(unknown)).toBeNull();
    expect(JSON.parse(taskFile('xctsk', unknown).text).turnpoints[1].waypoint).toEqual({ name: 'TP02', lat: -45, lon: 168.6 });
    expect(taskFile('cup', unknown).text.split('\r\n')[2]).toBe('"TP02","TP02",,4500.000S,16836.000E,,1,,,,""');
    expect(taskFile('gpx', unknown).text).toContain('<wpt lat="-45.000000" lon="168.600000"><name>TP02</name></wpt>');
    expect(taskFile('kml', unknown).text).toContain('<coordinates>168.253010,-44.784120,1180 168.600000,-45.000000 168.100000,-44.900000,640</coordinates>');
  });

  it('preserves the start launch name on the closing turnpoint of a closed loop', () => {
    const loop = waypoints(
      [
        { lat: 46.41, lon: 8.13, name: 'Fiesch' },
        { lat: 46.55, lon: 8.35 },
        { lat: 46.48, lon: 8.42 },
        { lat: 46.41, lon: 8.13, name: 'Fiesch' }
      ],
      [2200, 1800, 1950, 2200]
    );
    expect(loop.map(p => p.name)).toEqual(['Fiesch', 'TP02', 'TP03', 'Fiesch']);
    // Even if the closing point has no name property, it inherits the start launch name.
    const unnamedClose = waypoints(
      [
        { lat: 46.41, lon: 8.13, name: 'Fiesch' },
        { lat: 46.55, lon: 8.35 },
        { lat: 46.41, lon: 8.13 }
      ],
      [2200, 1800, 2200]
    );
    expect(unnamedClose.map(p => p.name)).toEqual(['Fiesch', 'TP02', 'Fiesch']);
  });

  it('uses confirmed or exact-launch altitude offline, preserves real 0 m DEM, and keeps unknown heights null', () => {
    const mixed = waypoints(
      [
        { lat: 45.84, lon: 6.23, name: 'Planfait' },
        { lat: 43.29, lon: 5.37, name: 'Sea' },
        { lat: 46.48, lon: 8.42 }
      ],
      [Number.NaN, 0, Number.NaN],
      { launchAltM: [1570.4, undefined, null] }
    );
    expect(mixed.map(p => p.altM)).toEqual([1570, 0, null]);
    expect(mixed.map(p => p.altSource)).toEqual(['launch', 'dem', 'unknown']);
    expect(xctrackCode(mixed)).toBeNull();
    const xctsk = JSON.parse(taskFile('xctsk', mixed).text);
    expect(xctsk.turnpoints[0].waypoint.altSmoothed).toBe(1570);
    expect(xctsk.turnpoints[1].waypoint.altSmoothed).toBe(0);
    expect(xctsk.turnpoints[2].waypoint).not.toHaveProperty('altSmoothed');
    expect(taskFile('cup', mixed).text).toContain(',1570m,');
    expect(taskFile('cup', mixed).text).toContain(',0m,');

    // When every turnpoint has either finite DEM (including 0 m) or exact-launch altitude, QR v2 succeeds.
    const resolved = waypoints(
      [{ lat: 45.84, lon: 6.23, name: 'Planfait', launchAltM: 1570 }, { lat: 43.29, lon: 5.37, name: 'Sea', launchAltM: 999 }],
      [Number.NaN, 0]
    );
    expect(resolved.map(p => p.altM)).toEqual([1570, 0]);
    expect(resolved.map(p => p.altSource)).toEqual(['launch', 'dem']);
    expect(xctrackCode(resolved)).toMatch(/^XCTSK:/);
  });

  it('never substitutes a cliff launch 300 m away when DEM is missing, while keeping exact-launch turnpoints', () => {
    const cliffLaunch = { lat: 45.8427, lon: 6.23, name: 'Cliff Launch', altitude: 1570 };
    // ~300 m south of cliffLaunch in the valley.
    const valleyWaypoint = { lat: 45.84, lon: 6.23 };
    const radiusCalls: number[] = [];
    // Even if a lookup ignores radiusM and returns the 300 m cliff launch, waypoints() rejects non-exact neighbors.
    const lookup = (_at: { lat: number; lon: number }, radiusM: number) => {
      radiusCalls.push(radiusM);
      return cliffLaunch;
    };

    const valley = waypoints([valleyWaypoint, { lat: 45.9, lon: 6.3 }], [Number.NaN, 1200], { launch: lookup });
    expect(radiusCalls).toEqual([2]);
    expect(valley[0]).toMatchObject({ altM: null, altSource: 'unknown' });
    expect(valley[1]).toMatchObject({ altM: 1200, altSource: 'dem' });
    expect(xctrackCode(valley)).toBeNull();

    // An exact-launch turnpoint (exact coords or within 1e-5 deg URL polyline rounding) resolves with provenance 'launch'.
    const exact = waypoints(
      [{ lat: cliffLaunch.lat, lon: cliffLaunch.lon, name: cliffLaunch.name }, { lat: cliffLaunch.lat + 5e-6, lon: cliffLaunch.lon }],
      [Number.NaN, Number.NaN],
      { launch: lookup }
    );
    expect(exact[0]).toMatchObject({ altM: 1570, altSource: 'launch' });
    expect(exact[1]).toMatchObject({ altM: 1570, altSource: 'launch' });
    expect(xctrackCode(exact)).toMatch(/^XCTSK:/);
  });
});

it('renders the resolved task as a QR code', () => {
  expect(qrSvg(xctrackCode(route)!)).toMatch(/^<svg/);
});
