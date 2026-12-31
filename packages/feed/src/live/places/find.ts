/** Search for launches and towns by name, or for launches near a place. */
import { decodeIndex, type SiteIndex } from '@av/client/sites';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/air/cache';
import type { Found } from '../../feed.ts';
import { mapReading, type Reading } from '../../reading.ts';
import { loadWithRetry } from '../../retry.ts';
import type { RequestCache } from '../requests.ts';
import type { LoadSites } from './squares.ts';

export function createFind(
  requests: RequestCache,
  load: LoadSites,
  loadSearch = async () => (await import('./search.ts')).search
) {
  const answers = new Cache<string, readonly Found[]>(20);
  return (text: string, near: LatLon): Reading<readonly Found[]> => {
    const index = requests.read('index', '', async signal => decodeIndex(await load<SiteIndex>('index', signal)));
    const part = requests.read('search', '', signal => loadWithRetry(loadSearch, undefined, signal));
    if (index.state !== 'ready') return index;
    return mapReading(part, search =>
      answers.of(`${near.lat},${near.lon},${text}`, () => search(index.value, text, near), [index.value])
    );
  };
}
