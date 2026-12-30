/** Search for launches and towns by name, or for launches near a place. */
import { decodeIndex, type SiteIndex } from '@av/client/sites';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import type { Found } from '../../feed.ts';
import { mapReading, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import type { LoadSites } from './squares.ts';

export function createFind(requests: RequestCache, load: LoadSites) {
  const answers = new Cache<string, readonly Found[]>(20);
  const index = () =>
    requests.read('index', '', async signal => {
      const [data, { search }] = await Promise.all([load<SiteIndex>('index', signal), import('./search.ts')]);
      return { data: decodeIndex(data), search };
    });
  return (text: string, near: LatLon): Reading<readonly Found[]> =>
    mapReading(index(), all =>
      answers.of(`${near.lat},${near.lon},${text}`, () => all.search(all.data, text, near), [all])
    );
}
