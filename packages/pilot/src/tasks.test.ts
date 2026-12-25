import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER, TELFES } from '../test/zones.ts';
import { distance, latLon } from './geo.ts';
import { decodeLine, encodeLine, encodeNumbers, encodePoints } from './polyline.ts';
import { TASK_FORMATS, taskFile, waypoints, xctrackCode, xctrackLink } from './tasks.ts';

const LINE = [KREUZJOCH, NEDER, TELFES] as const;
describe('routes as text and files', () => {
  const places = LINE.map(latLon);
  it('come back from a link', () => {
    const back = decodeLine(encodePoints(LINE))!;
    expect(back).toHaveLength(3);
    back.forEach((at, i) => expect(distance(at, LINE[i]!)).toBeLessThan(2));
    expect(encodeLine(places)).toBe(encodePoints(LINE));
  });
  it('refuse what is no route', () => {
    const nowhere = encodePoints([KREUZJOCH, KREUZJOCH]);
    for (const text of ['', '%', 'zzzzzzzz~~~~', '_p~iF', nowhere]) expect(decodeLine(text), text).toBeNull();
  });
});

describe('a route for an instrument', () => {
  /* round Queenstown and over the date line: a long name, the same one twice, a height nobody knows, 60 minutes that make a degree */
  const loop = waypoints([
    { lat: -44.78412, lon: 168.25301, name: 'Coronet Peak <Launch>', alt: 1180.4 },
    { lat: -44.999999, lon: -178.6, alt: 0 },
    { lat: 45.5, lon: 8.1, name: 'coronet peak', alt: null },
    { lat: -44.78412, lon: 168.25301, name: "Skyline's", alt: 1180.4 }
  ]);
  const known = loop.map(point => ({ ...point, alt: point.alt ?? 640 }));
  const fileOf = (format: (typeof TASK_FORMATS)[number]) => taskFile(format, loop);

  it('has short names, each only once, and ends a loop where it began', () => {
    expect(loop.map(({ name }) => name)).toEqual(['Coronet Peak', 'TP02', 'TP03', 'Coronet Peak']);
    const named = (...names: string[]) =>
      waypoints(names.map((name, i) => ({ lat: 0, lon: i, name, alt: 0 }))).map(({ name }) => name);
    expect(named('TP02', '', 'tp03', 'TP02')).toEqual(['TP02', 'TP04', 'tp03', 'TP05']);
    /* there and back again is no loop */
    expect(waypoints([loop[0]!, loop[0]!]).map(({ name }) => name)).toEqual(['Coronet Peak', 'TP02']);
  });
  it('is a file for XCTrack', () => {
    expect(JSON.parse(fileOf('xctsk').text)).toEqual({
      taskType: 'CLASSIC',
      version: 1,
      turnpoints: [
        { radius: 400, waypoint: { name: 'Coronet Peak', lat: -44.78412, lon: 168.25301, altSmoothed: 1180 } },
        { radius: 400, waypoint: { name: 'TP02', lat: -44.999999, lon: -178.6, altSmoothed: 0 } },
        { radius: 400, waypoint: { name: 'TP03', lat: 45.5, lon: 8.1 } },
        { radius: 400, waypoint: { name: 'Coronet Peak', lat: -44.78412, lon: 168.25301, altSmoothed: 1180 } }
      ]
    });
  });
  it('is a code for XCTrack only when every height is known', () => {
    expect(xctrackCode(loop)).toBeNull();
    const [, task] = /^XCTSK:(.*)$/.exec(xctrackCode(known)!)!;
    expect(JSON.parse(task!)).toEqual({
      taskType: 'CLASSIC',
      version: 2,
      t: known.map(({ name, lat, lon, alt }) => ({ n: name, z: encodeNumbers([lon * 1e5, lat * 1e5, alt, 400]) }))
    });
    expect(xctrackLink(loop.slice(0, 2))).toBe(
      'https://xctrack.org/xcplanner?route=-44.78412%2C168.25301%3A-45.00000%2C-178.60000'
    );
  });
  it('is a list of turnpoints and a task for SeeYou', () => {
    expect(fileOf('cup').text.split('\r\n')).toEqual([
      'name,code,country,lat,lon,elev,style,rwdir,rwlen,freq,desc',
      '"Coronet Peak","Coronet Peak",,4447.047S,16815.181E,1180m,1,,,,""',
      '"TP02","TP02",,4500.000S,17836.000W,0m,1,,,,""',
      '"TP03","TP03",,4530.000N,00806.000E,,1,,,,""',
      '-----Related Tasks-----',
      '"Route","???","Coronet Peak","TP02","TP03","Coronet Peak","???"',
      ''
    ]);
  });
  it('is a route for anything that reads GPX, and a line for a globe', () => {
    const quoted = waypoints([
      { lat: 47, lon: 11, name: "O'Brien", alt: 900 },
      { lat: 47.1, lon: 11, alt: null }
    ]);
    const gpx = taskFile('gpx', quoted).text;
    expect(gpx).toContain('<wpt lat="47.000000" lon="11.000000"><ele>900</ele><name>O&#39;Brien</name></wpt>');
    expect(gpx).toContain('<rtept lat="47.100000" lon="11.000000"><name>TP02</name></rtept>');
    const kml = taskFile('kml', quoted).text;
    expect(kml).toContain('<coordinates>11.000000,47.000000,900 11.000000,47.100000</coordinates></LineString>');
    expect(kml).toContain('<name>O&#39;Brien</name><Point><coordinates>11.000000,47.000000,900</coordinates></Point>');
  });
  it('has a name and a type a phone can open it by', () => {
    expect(TASK_FORMATS.map(format => [fileOf(format).name, fileOf(format).type])).toEqual([
      ['route.xctsk', 'application/xctsk'],
      ['route.cup', 'application/x-cup'],
      ['route.gpx', 'application/gpx+xml'],
      ['route.kml', 'application/vnd.google-earth.kml+xml']
    ]);
  });
});
