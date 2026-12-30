import { SITE_TILES } from '@av/client/site-version';
import { SiteCatalog, type Site } from './site-catalog';
import { catalogSlugIndex, slugFile, type SlugRow } from './site-slug';

/** Named links start with one shard. A cached or pre-shard deployment can still serve the world index. */
export class LaunchCatalog extends SiteCatalog {
  async resolveSlug(raw: string): Promise<Site | null | undefined> {
    const slug = raw.trim().toLowerCase();
    if (!this.worldLoaded) {
      const path = `/sites/${SITE_TILES.version}/${slugFile(slug)}`;
      const rows = await this.fetcher(path).catch(() => null) as Record<string, SlugRow> | null;
      if (rows && Object.hasOwn(rows, slug) && Array.isArray(rows[slug])) {
        const [lat, lon, altitude, name, region, country, english, regionEnglish] = rows[slug]!;
        if (Number.isInteger(lat) && Math.abs(lat) <= 85e5 && Number.isInteger(lon) && Math.abs(lon) <= 180e5 && typeof name === 'string' && name) {
          return { lat: lat / 1e5, lon: lon / 1e5, name, ...(altitude ? { altitude } : {}),
            ...(region ? { region } : {}), ...(country ? { country } : {}), ...(english ? { english } : {}),
            ...(regionEnglish ? { regionEnglish } : {}) };
        }
      }
      await this.loadWorld();
    }
    return catalogSlugIndex(this)?.find(slug);
  }
}
