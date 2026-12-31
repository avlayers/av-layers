import { hasSiteTile } from '@av/client/site-inventory';
import { paraglidingExcludedName, siteTileAt } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { SiteCatalog, type Site } from './site-catalog';
import { catalogSlugIndex, slugFile, type SlugRow } from './site-slug';

const RESOLVED = new WeakSet<Site>();

/** Named links start with one shard. A cached or pre-shard deployment can still serve the world index. */
export class LaunchCatalog extends SiteCatalog {
  /** Whether `site` already carries its tile's directions (from a shard row, a loaded tile, or an empty square). */
  hasDirections(site: Site): boolean {
    const key = siteTileAt(site.lat, site.lon);
    return RESOLVED.has(site) || this.hasLoadedTile(key) || !hasSiteTile(key);
  }

  async resolveSlug(raw: string): Promise<Site | null | undefined> {
    const slug = raw.trim().toLowerCase();
    if (!this.worldLoaded) {
      const path = `/sites/${SITE_TILES.version}/${slugFile(slug)}`;
      const rows = await this.fetcher(path).catch(() => null) as Record<string, SlugRow> | null;
      if (rows && Object.hasOwn(rows, slug) && Array.isArray(rows[slug])) {
        const [lat, lon, altitude, name, region, country, english, regionEnglish, wind, est, ref] = rows[slug]!;
        if (Number.isInteger(lat) && Math.abs(lat) <= 85e5 && Number.isInteger(lon) && Math.abs(lon) <= 180e5 && typeof name === 'string' && name) {
          const hasWind = Number.isInteger(wind) && wind! >= 0;
          const sectors = hasWind && !paraglidingExcludedName(name) ? wind! : 0;
          const site: Site = {
            lat: lat / 1e5, lon: lon / 1e5, name,
            ...(altitude ? { altitude } : {}),
            ...(region ? { region } : {}),
            ...(country ? { country } : {}),
            ...(english ? { english } : {}),
            ...(regionEnglish ? { regionEnglish } : {}),
            ...(sectors ? { wind: sectors } : {}),
            ...(sectors && est ? { windEstimated: true as const } : {}),
            ...(ref! > 0 ? { ref } : {})
          };
          if (hasWind) RESOLVED.add(site);
          return site;
        }
      }
      await this.loadWorld();
    }
    const found = catalogSlugIndex(this)?.find(slug);
    return found && this.hasLoadedTile(siteTileAt(found.lat, found.lon)) ? this.launchAt(found) ?? found : found;
  }
}
