import { hasSiteTile } from '@av/client/site-inventory';
import { paraglidingExcludedName, siteTileAt } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { SiteCatalog, type Site } from './site-catalog';
import { catalogSlugIndex, slugFile, type SlugRow } from './site-slug';

export interface LaunchDetails {
  readonly kind: 'ready';
  readonly site: Site;
  readonly directions: 'pending' | 'empty' | 'known';
}

/** The directory and legacy shards leave the sectors out. Only an unresolved row at the
 * same launch may borrow saved directions until its tile arrives. */
export function launchDetails(catalog: LaunchCatalog, current: Site, saved: Site | null = current): LaunchDetails {
  const key = siteTileAt(current.lat, current.lon);
  const resolved = catalog.hasDirections(current), loaded = catalog.hasLoadedTile(key);
  // A saved coordinate can reopen offline after the directory has already supplied a restriction.
  if (!resolved && (loaded || (current === saved && catalog.worldLoaded))) {
    const known = catalog.launchAt(current);
    if (known && (loaded || paraglidingExcludedName(known.name))) current = known;
  }
  const excluded = paraglidingExcludedName(current.name);
  // A starred coordinate can already carry a terrain estimate while its tile is still loading.
  const pending = !excluded && !resolved && !loaded && hasSiteTile(key);
  let site = current;
  if (saved && saved !== current && saved.lat === current.lat && saved.lon === current.lon) {
    const { own: _, english, wind, windEstimated, ...metadata } = saved;
    const translated = english && saved.name === current.name ? { english } : {};
    const prior = pending && !current.wind && wind ? { wind, ...(windEstimated ? { windEstimated } : {}) } : {};
    site = { ...metadata, ...translated, ...prior, ...current };
  }
  // An older pack can contain sectors alongside a restriction in its own name.
  if (excluded) {
    const { wind: _, windEstimated: __, english, ...restricted } = site;
    site = english && paraglidingExcludedName(english) ? { ...restricted, english } : restricted;
  }
  return { kind: 'ready', site, directions: pending ? 'pending' : site.wind ? 'known' : 'empty' };
}

/** Named links start with one shard. A cached or pre-shard deployment can still serve the world index. */
export class LaunchCatalog extends SiteCatalog {
  private readonly resolved = new WeakSet<Site>();

  /** Whether `site` came from a slug shard row carrying its tile's directions. */
  hasDirections(site: Site): boolean {
    return this.resolved.has(site);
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
        if (hasWind) this.resolved.add(site);
        return site;
      }
    }
    return null;
  }
}
