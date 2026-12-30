import { describe, expect, it } from 'vitest';
import { TASK_FORMATS } from './model.ts';
import { taskFile, waypoints, xctrackCode, xctrackLink } from './tasks.ts';

describe('export of a route', () => {
  /* around Queenstown and across the date line: a long name, a repeated name, a missing height, and 60 minutes that round up to a degree */
  const loop = waypoints([
    { lat: -44.78412, lon: 168.25301, name: 'Coronet Peak <Launch>', altM: 1180.4 },
    { lat: -44.999999, lon: -178.6, altM: 0 },
    { lat: 45.5, lon: 8.1, name: 'coronet peak', altM: null },
    { lat: -44.78412, lon: 168.25301, name: "Skyline's", altM: 1180.4 }
  ]);
  const known = loop.map(point => ({ ...point, altM: point.altM ?? 640 }));
  const fileOf = (format: (typeof TASK_FORMATS)[number]) => taskFile(format, loop);

  it('gives points short unique names, and the end of a closed route the name of its start', () => {
    expect(loop.map(({ name }) => name)).toEqual(['Coronet Peak', 'TP02', 'TP03', 'Coronet Peak']);
    const named = (...names: string[]) =>
      waypoints(names.map((name, i) => ({ lat: 0, lon: i, name, altM: 0 }))).map(({ name }) => name);
    expect(named('TP02', '', 'tp03', 'TP02')).toEqual(['TP02', 'TP04', 'tp03', 'TP05']);
    /* out and back is not a closed route */
    expect(waypoints([loop[0]!, loop[0]!]).map(({ name }) => name)).toEqual(['Coronet Peak', 'TP02']);
  });
  it('writes a file for XCTrack', () => {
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
  it('writes an XCTrack code only if all heights are known', () => {
    expect(xctrackCode(loop)).toBeNull();
    expect(xctrackCode(known)).toBe('XCTSK:{"taskType":"CLASSIC","version":2,"t":[{"n":"Coronet Peak","z":"i||a_@v{ipGwhA_X"},{"n":"TP02","z":"~xaaa@~`tqG?_X"},{"n":"TP03","z":"_`mp@_vutG_g@_X"},{"n":"Coronet Peak","z":"i||a_@v{ipGwhA_X"}]}');
    expect(xctrackLink(loop.slice(0, 2))).toBe(
      'https://xctrack.org/xcplanner?route=-44.78412%2C168.25301%3A-45.00000%2C-178.60000'
    );
  });
  it('writes a waypoint file and a task for SeeYou', () => {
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
  it('writes GPX and KML', () => {
    const quoted = waypoints([
      { lat: 47, lon: 11, name: "O'Brien", altM: 900 },
      { lat: 47.1, lon: 11, altM: null }
    ]);
    const gpx = taskFile('gpx', quoted).text;
    expect(gpx).toContain('<wpt lat="47.000000" lon="11.000000"><ele>900</ele><name>O&#39;Brien</name></wpt>');
    expect(gpx).toContain('<rtept lat="47.100000" lon="11.000000"><name>TP02</name></rtept>');
    const kml = taskFile('kml', quoted).text;
    expect(kml).toContain('<coordinates>11.000000,47.000000,900 11.000000,47.100000</coordinates></LineString>');
    expect(kml).toContain('<name>O&#39;Brien</name><Point><coordinates>11.000000,47.000000,900</coordinates></Point>');
  });
  it('gives files a name and a media type', () => {
    expect(TASK_FORMATS.map(format => [fileOf(format).name, fileOf(format).type])).toEqual([
      ['route.xctsk', 'application/xctsk'],
      ['route.cup', 'application/x-cup'],
      ['route.gpx', 'application/gpx+xml'],
      ['route.kml', 'application/vnd.google-earth.kml+xml']
    ]);
  });
});

it('escapes XML in resolved names', () => {
  expect(taskFile('gpx', [{ name: 'A&B', lat: 1, lon: 2, altM: 3 }]).text).toContain('<name>A&#38;B</name>');
});
