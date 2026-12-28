import { describe, expect, it } from 'vitest';
import { placeIn } from './coords.ts';

const INNSBRUCK = { lat: 47.2692, lon: 11.4041 };
const at = (text: string) => {
  const place = placeIn(text);
  return place && { lat: Number(place.lat.toFixed(4)), lon: Number(place.lon.toFixed(4)) };
};
describe('coordinates in the search', () => {
  it.each([
    '47.2692, 11.4041',
    '47.2692 11.4041',
    '47.2692/11.4041',
    '47.2692° N, 11.4041° E',
    '47.2692N 11.4041E',
    'N47.2692 E11.4041',
    'N 47.2692, O 11.4041',
    'https://www.google.com/maps/@47.2692,11.4041,12z',
    'https://www.google.com/maps?q=47.2692,11.4041',
    'https://maps.apple.com/?ll=47.2692,11.4041&z=12',
    '47°16\'09.1"N 11°24\'14.8"E',
    "47° 16.152' N, 11° 24.246' E",
    'N 47°16′09.1″ E 11°24′14.8″'
  ])('reads %s', text => {
    expect(at(text)).toEqual(INNSBRUCK);
  });
  it.each([
    'gps 47.1234, 11.5678',
    'coords 47.1234, 11.5678',
    '47.1234, 11.5678 wind',
    'gps 47.1234, 11.5678 west',
    'près 47.1234, 11.5678',
    '5 m/s 47.1234, 11.5678',
    '47.1234, 11.5678 W-NW',
    'N47.1234 E11.5678',
    '47.1234N 11.5678E'
  ])('ignores adjacent words in %s', text => {
    expect(at(text)).toEqual({ lat: 47.1234, lon: 11.5678 });
  });
  it('ignores unicode place names beside coordinates', () => {
    expect(at('47.4900, 12.0600 Wörgl')).toEqual({ lat: 47.49, lon: 12.06 });
    expect(at('grün -45.5, 11.5')).toEqual({ lat: -45.5, lon: 11.5 });
  });
  it('support south and west', () => {
    expect(at('33.45° S, 70.65° W')).toEqual({ lat: -33.45, lon: -70.65 });
    expect(at('-33.45, -70.65')).toEqual({ lat: -33.45, lon: -70.65 });
    expect(at("33°27'S 70°39'W")).toEqual({ lat: -33.45, lon: -70.65 });
    expect(at('-45.5S, 11.5E')).toEqual({ lat: -45.5, lon: 11.5 });
    expect(at('-45.5S, -11.5W')).toEqual({ lat: -45.5, lon: -11.5 });
    expect(at('S -45.5, W -11.5')).toEqual({ lat: -45.5, lon: -11.5 });
    expect(at("-45°30'S 11°30'E")).toEqual({ lat: -45.5, lon: 11.5 });
  });
  it.each([
    'Elfer',
    'Zinnen 2 3',
    'Startplatz 12',
    '99.5, 10.2',
    '47.2, 190.5',
    '47.26',
    '1047.1234, 11.5678',
    '-1047.1234, 11.5678',
    '47.1234, 1011.5678',
    '1.47.1234, 11.5678',
    '47.1234, 11.5678.9',
    '1-45.5, 11.5',
    '1-45.5N, 11.5E',
    '--45.5, 11.5',
    "1047°16'N 11°24'E",
    'N 47.1 S, 11.5 E',
    'N 47.1 N, 11.5 E',
    '47.1 N, E 11.5 W',
    '47.1 N, E 11.5 O',
    "N 47°16' S, 11°24' E",
    '-45.5N, 11.5E',
    'N -45.5, 11.5E',
    '45.5N, -11.5E',
    '45.5N, -11.5O',
    '45.5N, O -11.5',
    "-45°30'N 11°30'E"
  ])('leaves %s to the search', text => {
    expect(placeIn(text)).toBeNull();
  });
  it('stays linear on long whitespace runs after partial coordinates', () => {
    const pad = ' '.repeat(20_000);
    const start = performance.now();
    expect(placeIn(`1.1${pad}x`)).toBeNull();
    expect(placeIn(`47°${pad}x`)).toBeNull();
    expect(placeIn(`47°16${pad}x`)).toBeNull();
    expect(placeIn(`47°16'${pad}x`)).toBeNull();
    expect(placeIn(`47°16 09${pad}x`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(200);
  });
});
