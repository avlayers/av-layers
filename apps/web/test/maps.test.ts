/** The place of a view in a maps app: the one the phone picks on Android, a choice on an iPhone, Google Maps on a computer. */
import { describe, expect, it, vi } from 'vitest';
import { latLon } from '@av/pilot';
import { S } from '@av/state';
import { mapsApps } from '../src/places/elsewhere.ts';
import { find, nameOf, open } from './app.ts';

describe('the place in a maps app', () => {
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148';
  const on = (userAgent: string) => vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5 });
  const links = (where: string) =>
    [...document.querySelectorAll<HTMLAnchorElement>(`${where} a.button`)].map(a => [a.textContent, a.href, a.target]);
  const at = ({ lat, lon }: { lat: number; lon: number }) => `${lat.toFixed(5)},${lon.toFixed(5)}`;
  it('opens the launch in the maps app an Android phone picks, without a new tab', async () => {
    on(ANDROID);
    await open('open:elfer', 'show:share');
    const ll = at(S.site!);
    expect(links('.share-maps')).toEqual([['Open in maps app', `geo:${ll}?q=${ll}(Elfer)`, '']]);
  });
  it('offers Apple Maps and Google Maps on an iPhone, which opens no geo: link', async () => {
    on(IPHONE);
    await open('open:elfer', 'show:share');
    const ll = at(S.site!);
    const query = ll.replace(',', '%2C');
    expect(links('.share-maps')).toEqual([
      ['Open in Apple Maps', `https://maps.apple.com/?ll=${ll}&q=Elfer`, '_blank'],
      ['Open in Google Maps', `https://www.google.com/maps/search/?api=1&query=${query}`, '_blank']
    ]);
  });
  it('opens Google Maps on a computer, and the start of a route or glide', async () => {
    await open('route', 'route-load:stubai', 'show:share');
    const ll = at(latLon(S.route.points[0]!));
    expect(links('.share-maps')).toEqual([
      ['Open in Google Maps', `https://www.google.com/maps/search/?api=1&query=${ll.replace(',', '%2C')}`, '_blank']
    ]);
    on(ANDROID);
    await open('open:elfer', 'glide', 'tap:195912,129480', 'show:share');
    expect(links('.share-maps')[0]?.[1]).toBe(`geo:${at(S.site!)}?q=${at(S.site!)}(Elfer)`);
  });
  it('is on the page of a shared link, for the phone that opens it', async () => {
    on(IPHONE);
    await open('?site=47.09860,11.32430&sent=2026-08-12T18:00Z');
    expect(links('.shared').map(([words]) => words)).toEqual(['Open in Apple Maps', 'Open in Google Maps']);
    expect(nameOf('.shot svg')).toMatch(/^Elfer, /);
    expect(find('.shot svg').innerHTML).toMatch(/>[\d,]+ m</);
  });
  it('gives the driver directions in the app of their phone', async () => {
    const doors = () =>
      [...document.querySelectorAll<HTMLAnchorElement>('.pickup-doors a')].map(a => [
        a.textContent,
        a.getAttribute('aria-label'),
        a.href,
        a.target
      ]);
    on(IPHONE);
    await open('open:elfer', 'glide', 'tap:195912,129480', 'show:pickup');
    const ll = at(latLon(S.glide.goal!));
    expect(doors()).toEqual([
      [
        'Apple Maps',
        'Directions in Apple Maps',
        expect.stringMatching(new RegExp(`^https://maps.apple.com/\\?ll=${ll}&q=`)),
        '_blank'
      ],
      [
        'Google Maps',
        'Directions in Google Maps',
        `https://www.google.com/maps/dir/?api=1&destination=${ll.replace(',', '%2C')}`,
        '_blank'
      ]
    ]);
    on(ANDROID);
    await open('open:elfer', 'glide', 'tap:195912,129480', 'show:pickup');
    expect(doors()).toEqual([
      ['Directions', 'Directions in the maps app', expect.stringMatching(new RegExp(`^geo:${ll}\\?q=${ll}`)), '']
    ]);
  });
  it('keeps a name with brackets and signs a label', () => {
    const [android] = mapsApps({ lat: 47, lon: 11 }, 'Elfer (Stubai) #1 & Co, Nord', 'android');
    const [apple] = mapsApps({ lat: 47, lon: 11 }, 'Elfer (Stubai) #1 & Co, Nord', 'apple');
    expect(android!.href).toBe('geo:47.00000,11.00000?q=47.00000,11.00000(Elfer%20Stubai%20%231%20%26%20Co%2C%20Nord)');
    expect(apple!.href).toBe(
      'https://maps.apple.com/?ll=47.00000,11.00000&q=Elfer%20Stubai%20%231%20%26%20Co%2C%20Nord'
    );
    expect(mapsApps({ lat: 47, lon: 11 }, '', 'android')[0]!.href).toBe('geo:47.00000,11.00000?q=47.00000,11.00000');
  });
});
