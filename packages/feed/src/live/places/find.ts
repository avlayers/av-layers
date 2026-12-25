/** Search for launches and towns by name, or for launches near a place. */
import { decodeIndex, matchSites, type Site, type SiteIndex } from '@av/client/sites';
import { xy, type LatLon } from '@av/pilot';
import type { Found } from '../../feed.ts';
import { mapReading, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import type { LoadSites } from './squares.ts';

const MOST = 24;
const MOST_TOWNS = 6;
const foundFrom = (kind: Found['kind'], { name, region, lat, lon }: Site): Found => ({
  kind,
  name,
  area: region ?? '',
  place: { lat, lon }
});

export function createFind(requests: RequestCache, load: LoadSites) {
  const index = () => requests.ask('index', '', async signal => decodeIndex(await load<SiteIndex>('index', signal)));
  return (text: string, near: LatLon): Reading<readonly Found[]> =>
    mapReading(index(), ({ sites, places }) => {
      const [x, y] = xy(near.lat, near.lon);
      const far = ({ lat, lon }: LatLon): number => {
        const [a, b] = xy(lat, lon);
        return Math.hypot(a - x, b - y);
      };
      const nearest = (list: readonly Site[]): Site[] =>
        list
          .map(site => ({ site, away: far(site) }))
          .sort((a, b) => a.away - b.away)
          .map(({ site }) => site);
      const match = matchSites(sites, places, text, { priority: far });
      const launches = match ? match.ranked.flatMap(nearest) : nearest(sites);
      const towns = match?.towns.slice(0, MOST_TOWNS) ?? [];
      return [
        ...launches.slice(0, MOST - towns.length).map(site => foundFrom('launch', site)),
        ...towns.map(({ place }) => foundFrom('town', place))
      ];
    });
}
