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
  });

  it('keeps an unknown height unknown, never 0 m', () => {
    expect(unknown.map(p => p.altM)).toEqual([1180, null, 640]);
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

  it('falls back to catalog elevation then 0 m when offline task fallback is enabled', () => {
    const offline = waypoints(
      [{ lat: 46.41, lon: 8.13, name: 'Fiesch' }, { lat: 46.55, lon: 8.35 }, { lat: 46.48, lon: 8.42 }],
      [Number.NaN, 1800, Number.NaN],
      { fallbackAltM: [2212.4, undefined, null], zeroFallback: true }
    );
    expect(offline.map(p => p.altM)).toEqual([2212, 1800, 0]);
    expect(xctrackQrText(offline)).toMatch(/^XCTSK:/);
    expect(JSON.parse(routeFile('xctsk', offline).text).turnpoints.map((tp: { waypoint: { altSmoothed: number } }) => tp.waypoint.altSmoothed)).toEqual([2212, 1800, 0]);
    expect(routeFile('cup', offline).text).toContain(',0m,');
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

  it('writes a version 1 task file with TAKEOFF/SSS/ESS turnpoint types and sss.timeGates', () => {
    const file = routeFile('xctsk', route, { routeAt: '2026-12-08T13:00:00Z' });
    expect(file.name).toBe('route.xctsk');
    expect(JSON.parse(file.text)).toEqual({
      taskType: 'CLASSIC', version: 1,
      turnpoints: [
        { radius: 400, type: 'TAKEOFF', waypoint: { name: 'Coronet Peak', lat: -44.78412, lon: 168.25301, altSmoothed: 1180 } },
        { radius: 400, type: 'SSS', waypoint: { name: 'TP02', lat: -45, lon: 168.6, altSmoothed: 230 } },
        { radius: 400, type: 'ESS', waypoint: { name: 'TP03', lat: -44.9, lon: 168.1, altSmoothed: 640 } }
      ],
      sss: { type: 'RACE', direction: 'EXIT', timeGates: ['13:00:00Z'] }
    });
    // A 2-point route uses SSS -> ESS and omits sss when routeAt is absent.
    const two = JSON.parse(routeFile('xctsk', route.slice(0, 2)).text);
    expect(two.turnpoints.map((tp: { type?: string }) => tp.type)).toEqual(['SSS', 'ESS']);
    expect(two.sss).toBeUndefined();
  });
});

describe('route files', () => {
  it('writes SeeYou waypoints and a task over them', () => {
    const lines = routeFile('cup', route).text.split('\r\n');
    expect(lines[1]).toBe('"Coronet Peak","Coronet Peak",,4447.047S,16815.181E,1180m,1,,,,""');
    expect(lines).toContain('"Route","???","Coronet Peak","TP02","TP03","???"');
  });

  it('carries a minute that rounds to 60 into the degree', () => {
    const lines = routeFile('cup', [{ name: 'A', lat: 46.99999999, lon: -7.999999999, altM: 0 }, { name: 'B', lat: 0, lon: 0, altM: 0 }]).text.split('\r\n');
    expect(lines[1]).toContain(',4700.000N,00800.000W,');
  });

  it('writes GPX waypoints and a route, escaping names', () => {
    const text = routeFile('gpx', [{ name: 'A&B', lat: 1, lon: 2, altM: 3 }, ...route.slice(1)]).text;
    expect(text).toContain('<wpt lat="1.000000" lon="2.000000"><ele>3</ele><name>A&#38;B</name></wpt>');
    expect(text.match(/<rtept /g)).toHaveLength(3);
  });

  it('writes a KML line and placemarks', () => {
    const text = routeFile('kml', route).text;
    expect(text).toContain('<coordinates>168.253010,-44.784120,1180 168.600000,-45.000000,230 168.100000,-44.900000,640</coordinates>');
    expect(text.match(/<Point>/g)).toHaveLength(3);
  });
});
