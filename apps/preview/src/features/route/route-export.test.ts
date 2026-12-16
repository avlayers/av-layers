import { describe, expect, it } from 'vitest';
import { qrSvg, routeFile, waypoints, xctrackLink, xctrackQrText } from './route-export';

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
    expect(xctrackQrText(unknown)).toBeNull();
    expect(JSON.parse(routeFile('xctsk', unknown).text).turnpoints[1].waypoint).toEqual({ name: 'TP02', lat: -45, lon: 168.6 });
    expect(routeFile('cup', unknown).text.split('\r\n')[2]).toBe('"TP02","TP02",,4500.000S,16836.000E,,1,,,,""');
    expect(routeFile('gpx', unknown).text).toContain('<wpt lat="-45.000000" lon="168.600000"><name>TP02</name></wpt>');
    expect(routeFile('kml', unknown).text).toContain('<coordinates>168.253010,-44.784120,1180 168.600000,-45.000000 168.100000,-44.900000,640</coordinates>');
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
    expect(xctrackQrText(mixed)).toBeNull();
    const xctsk = JSON.parse(routeFile('xctsk', mixed).text);
    expect(xctsk.turnpoints[0].waypoint.altSmoothed).toBe(1570);
    expect(xctsk.turnpoints[1].waypoint.altSmoothed).toBe(0);
    expect(xctsk.turnpoints[2].waypoint).not.toHaveProperty('altSmoothed');
    expect(routeFile('cup', mixed).text).toContain(',1570m,');
    expect(routeFile('cup', mixed).text).toContain(',0m,');

    // When every turnpoint has either finite DEM (including 0 m) or exact-launch altitude, QR v2 succeeds.
    const resolved = waypoints(
      [{ lat: 45.84, lon: 6.23, name: 'Planfait', launchAltM: 1570 }, { lat: 43.29, lon: 5.37, name: 'Sea', launchAltM: 999 }],
      [Number.NaN, 0]
    );
    expect(resolved.map(p => p.altM)).toEqual([1570, 0]);
    expect(resolved.map(p => p.altSource)).toEqual(['launch', 'dem']);
    expect(xctrackQrText(resolved)).toMatch(/^XCTSK:/);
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
    expect(xctrackQrText(valley)).toBeNull();

    // An exact-launch turnpoint (exact coords or within 1e-5 deg URL polyline rounding) resolves with provenance 'launch'.
    const exact = waypoints(
      [{ lat: cliffLaunch.lat, lon: cliffLaunch.lon, name: cliffLaunch.name }, { lat: cliffLaunch.lat + 5e-6, lon: cliffLaunch.lon }],
      [Number.NaN, Number.NaN],
      { launch: lookup }
    );
    expect(exact[0]).toMatchObject({ altM: 1570, altSource: 'launch' });
    expect(exact[1]).toMatchObject({ altM: 1570, altSource: 'launch' });
    expect(xctrackQrText(exact)).toMatch(/^XCTSK:/);
  });
});

it('gives an unnamed turnpoint a fallback name no other turnpoint carries', () => {
  const named = waypoints([{ lat: 0, lon: 0, name: 'TP02' }, { lat: 0, lon: 1 }, { lat: 0, lon: 2, name: 'tp03' }, { lat: 0, lon: 3, name: 'TP02' }], [0, 0, 0, 0]);
  expect(named.map(point => point.name)).toEqual(['TP02', 'TP04', 'tp03', 'TP05']);
});

describe('XCTrack', () => {
  it('carries the task in a QR as plain signed integers', () => {
    const text = xctrackQrText(route)!;
    expect(text.startsWith('XCTSK:')).toBe(true);
    const task = JSON.parse(text.slice(6));
    expect(task).toMatchObject({ taskType: 'CLASSIC', version: 2 });
    expect(task.t).toHaveLength(3);
    expect(task.t[0].n).toBe('Coronet Peak');
    expect(qrSvg(text)).toMatch(/^<svg/);
  });

  it('links to the planner with five decimals', () => {
    expect(xctrackLink(route)).toBe('https://xctrack.org/xcplanner?route=-44.78412%2C168.25301%3A-45.00000%2C168.60000%3A-44.90000%2C168.10000');
  });

  it('writes a version 1 free-flight task file without TAKEOFF/SSS/ESS roles or sss race gates', () => {
    const file = routeFile('xctsk', route);
    expect(file.name).toBe('route.xctsk');
    expect(JSON.parse(file.text)).toEqual({
      taskType: 'CLASSIC', version: 1,
      turnpoints: [
        { radius: 400, waypoint: { name: 'Coronet Peak', lat: -44.78412, lon: 168.25301, altSmoothed: 1180 } },
        { radius: 400, waypoint: { name: 'TP02', lat: -45, lon: 168.6, altSmoothed: 230 } },
        { radius: 400, waypoint: { name: 'TP03', lat: -44.9, lon: 168.1, altSmoothed: 640 } }
      ]
    });
    const parsed = JSON.parse(file.text);
    expect(parsed.sss).toBeUndefined();
    expect(parsed.turnpoints.every((tp: { type?: string }) => tp.type === undefined)).toBe(true);
  });
});

describe('route files', () => {
  it('writes SeeYou waypoints and a task over them', () => {
    const lines = routeFile('cup', route).text.split('\r\n');
    expect(lines[1]).toBe('"Coronet Peak","Coronet Peak",,4447.047S,16815.181E,1180m,1,,,,""');
    expect(lines).toContain('"Route","???","Coronet Peak","TP02","TP03","???"');
  });

  it('deduplicates closed-loop waypoint headers in .cup while keeping start and goal in Related Tasks', () => {
    const loop = waypoints(
      [
        { lat: 45.84, lon: 6.23, name: 'Planfait' },
        { lat: 45.95, lon: 6.35, name: 'Turn' },
        { lat: 45.84, lon: 6.23, name: 'Planfait' }
      ],
      [960, 1800, 960]
    );
    const [headerPart, taskPart] = routeFile('cup', loop).text.split('\r\n-----Related Tasks-----\r\n');
    const headerRows = headerPart!.split('\r\n').slice(1);
    expect(headerRows).toHaveLength(2);
    expect(headerRows.filter(row => row.startsWith('"Planfait","Planfait",'))).toHaveLength(1);
    expect(headerRows.filter(row => row.startsWith('"Turn","Turn",'))).toHaveLength(1);
    expect(taskPart!.trim()).toBe('"Route","???","Planfait","Turn","Planfait","???"');
  });

  it('carries a minute that rounds to 60 into the degree', () => {
    const lines = routeFile('cup', [{ name: 'A', lat: 46.99999999, lon: -7.999999999, altM: 0, altSource: 'dem' }, { name: 'B', lat: 0, lon: 0, altM: 0, altSource: 'dem' }]).text.split('\r\n');
    expect(lines[1]).toContain(',4700.000N,00800.000W,');
  });

  it('writes GPX waypoints and a route, escaping names', () => {
    const text = routeFile('gpx', [{ name: 'A&B', lat: 1, lon: 2, altM: 3, altSource: 'dem' }, ...route.slice(1)]).text;
    expect(text).toContain('<wpt lat="1.000000" lon="2.000000"><ele>3</ele><name>A&#38;B</name></wpt>');
    expect(text.match(/<rtept /g)).toHaveLength(3);
  });

  it('writes a KML line and placemarks', () => {
    const text = routeFile('kml', route).text;
    expect(text).toContain('<coordinates>168.253010,-44.784120,1180 168.600000,-45.000000,230 168.100000,-44.900000,640</coordinates>');
    expect(text.match(/<Point>/g)).toHaveLength(3);
  });
});
