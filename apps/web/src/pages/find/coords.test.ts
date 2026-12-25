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
  it('support south and west', () => {
    expect(at('33.45° S, 70.65° W')).toEqual({ lat: -33.45, lon: -70.65 });
    expect(at('-33.45, -70.65')).toEqual({ lat: -33.45, lon: -70.65 });
    expect(at("33°27'S 70°39'W")).toEqual({ lat: -33.45, lon: -70.65 });
  });
  it.each(['Elfer', 'Zinnen 2 3', 'Startplatz 12', '99.5, 10.2', '47.2, 190.5', '47.26'])(
    'leaves %s to the search',
    text => {
      expect(placeIn(text)).toBeNull();
    }
  );
});
