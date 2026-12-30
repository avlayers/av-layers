import { matchSites, type decodeIndex, type Site } from '@av/client/sites';
import { xy, type LatLon } from '@av/pilot';
import type { Found } from '../../feed.ts';

const MAX = 24;
const MAX_TOWNS = 6;
const foundFrom = (kind: Found['kind'], { name, region, lat, lon }: Site): Found => ({
  kind,
  name,
  area: region ?? '',
  place: { lat, lon }
});

type Index = ReturnType<typeof decodeIndex>;
/** Without the names that have the text only in the middle of a word, unless there are no others: `elf` is not for `Segelflugplatz`. */
function goodOnes(ranked: readonly (readonly Site[])[]): readonly (readonly Site[])[] {
  const better = ranked.slice(0, -1);
  return better.some(({ length }) => length > 0) ? better : ranked;
}
export function search({ sites, places }: Index, text: string, near: LatLon): readonly Found[] {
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
  const launches = match ? goodOnes(match.ranked).flatMap(nearest) : nearest(sites);
  const towns = match?.towns.slice(0, MAX_TOWNS) ?? [];
  return [
    ...launches.slice(0, MAX - towns.length).map(site => foundFrom('launch', site)),
    ...towns.map(({ place }) => foundFrom('town', place))
  ];
}
