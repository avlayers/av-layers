import { eachRow, paraglidingExcludedName, siteTileAt, validSection, type SiteIndex } from '@av/client/sites';
import { spotKey } from './saved-places';
import type { Site } from './site-catalog';

/** Merge tile-only launch metadata (`wind`, `windEstimated`, `ref`) onto decoded index sites. */
export function enrichSitesFromTiles(
  sites: readonly Site[],
  readTile: (key: number) => Pick<SiteIndex, 'pge' | 'osm'> | undefined
): Site[] {
  const byTile = new Map<number, Map<string, Pick<Site, 'wind' | 'windEstimated' | 'ref'>>>();
  const tileMeta = (key: number) => {
    let entries = byTile.get(key);
    if (entries) return entries;
    entries = new Map();
    const body = readTile(key);
    if (body) {
      for (const section of [body.pge, body.osm].filter(validSection)) {
        eachRow(section, (i, lat, lon) => {
          const name = section.name[i]!;
          if (!name) return;
          const excluded = paraglidingExcludedName(name);
          const wind = excluded ? 0 : section.wind?.[i] ?? 0;
          const est = excluded ? 0 : section.est?.[i] ? 1 : 0;
          const ref = section.ref?.[i] ?? 0;
          entries!.set(spotKey({ lat, lon }), {
            ...(wind ? { wind } : {}),
            ...(wind && est ? { windEstimated: true as const } : {}),
            ...(ref ? { ref } : {})
          });
        });
      }
    }
    byTile.set(key, entries);
    return entries;
  };
  return sites.map(site => {
    const meta = tileMeta(siteTileAt(site.lat, site.lon)).get(spotKey(site));
    return meta ? { ...site, ...meta } : site;
  });
}
