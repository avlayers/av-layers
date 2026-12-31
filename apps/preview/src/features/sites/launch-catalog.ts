import { paraglidingExcludedName } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { SiteCatalog, type Site } from './site-catalog';
import { catalogSlugIndex, slugFile, type SlugRow } from './site-slug';

const RESOLVED = new WeakSet<Site>();

/** Named links start with one shard. A cached or pre-shard deployment can still serve the world index. */
export class LaunchCatalog extends SiteCatalog {
  /** Whether `site` came from a slug shard row carrying its tile's directions. */
  hasDirections(site: Site): boolean {
    return RESOLVED.has(site);
  }

  async resolveSlug(raw: string): Promise<Site | null | undefined> {
    const slug = raw.trim().toLowerCase();
    const known = this.worldLoaded && catalogSlugIndex(this)?.find(slug);
    if (known) return known;
    // The world index knows only current slugs; its shards also keep old ones.
    const site = await this.shardSite(slug);
    if (site || this.worldLoaded) return site;
    await this.loadWorld();
    return catalogSlugIndex(this)?.find(slug);
  }

  private async shardSite(slug: string): Promise<Site | null> {
    const rows = await this.fetcher(`/sites/${SITE_TILES.version}/${slugFile(slug)}`).catch(() => null) as Record<string, SlugRow> | null;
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
    return null;
  }
}
