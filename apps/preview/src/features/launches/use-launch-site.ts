import { siteTileAt } from '@av/client/sites';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { hasPacks, packsSupported } from '../packs/pack-flag';
import { launchDetails, type LaunchCatalog, type LaunchDetails } from '../sites/launch-catalog';
import { defaultName } from '../sites/saved-places';
import type { Site } from '../sites/site-catalog';
import type { LaunchRoute } from './launch-route';

const SITE_TILE_WAIT_MS = 8_000;

type SiteLookup = LaunchDetails
  | { readonly kind: 'loading'; readonly site?: never }
  | { readonly kind: 'missing'; readonly site?: never }
  | { readonly kind: 'error'; readonly site?: never };

export function onResume(check: () => void) {
  const events = new AbortController(), options = { signal: events.signal };
  const run = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) check(); };
  window.addEventListener('pageshow', run, options);
  document.addEventListener('visibilitychange', run, options);
  window.addEventListener('online', run, options);
  return () => events.abort();
}

/** Show saved weather immediately. A current shard or tile owns the final directions. */
export function useLaunchSite(
  catalog: LaunchCatalog, { slug, spot }: LaunchRoute,
  lookup: ReturnType<LaunchCatalog['resolveSlug']> | null | undefined, worldLoaded: boolean
) {
  const [result, publish] = useState<SiteLookup>({ kind: 'loading' });
  const [attempt, setAttempt] = useState({ lookup });
  const retrySite = useCallback(() => setAttempt({ lookup: null }), []);
  const lat = spot?.lat, lon = spot?.lon;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    publish({ kind: 'loading' });

    const readDirections = async (site: Site, force: boolean) => {
      const key = siteTileAt(site.lat, site.lon);
      await catalog.loadTile(key, force);
      if (!active || !catalog.hasLoadedTile(key)) return;
      stop?.();
      const tiled = lat === undefined ? catalog.launchAt(site) : catalog.at(site);
      publish(launchDetails(catalog, tiled ?? site, site));
    };

    const refresh = async (saved: Site | null, opening?: typeof lookup) => {
      stop?.();
      const retry = () => { void refresh(saved); };
      if (saved && navigator.onLine === false) { stop = onResume(retry); return; }
      let found: Site | null | undefined;
      if (lat !== undefined && lon !== undefined) {
        const point = { lat, lon };
        await Promise.race([
          catalog.loadTile(siteTileAt(lat, lon)),
          new Promise<void>(done => { timer = setTimeout(done, SITE_TILE_WAIT_MS); })
        ]);
        clearTimeout(timer);
        if (!active) return;
        found = catalog.at(point) ?? saved ?? { ...point, name: defaultName(point), own: true };
      } else {
        found = await (opening ?? catalog.resolveSlug(slug ?? ''));
        if (!active) return;
        if (!found) {
          if (saved) stop = onResume(retry);
          else publish({ kind: found === null ? 'missing' : 'error' });
          return;
        }
        if (!catalog.hasDirections(found) && catalog.hasLoadedTile(siteTileAt(found.lat, found.lon))) {
          found = catalog.launchAt(found) ?? found;
        }
      }
      const details = launchDetails(catalog, found, saved);
      publish(details);
      if (details.directions === 'pending') {
        stop = onResume(() => { void readDirections(details.site, true); });
        await readDirections(details.site, false);
      }
    };

    const resolve = async () => {
      const saved = slug && hasPacks() && packsSupported()
        ? await import('../packs/launch-offline').then(module => module.savedLaunch(slug)).catch(() => null)
        : null;
      if (!active) return;
      if (saved) publish({ kind: 'ready', site: saved, directions: saved.wind ? 'known' : 'pending' });
      await refresh(saved, attempt.lookup);
    };
    void resolve();
    return () => { active = false; clearTimeout(timer); stop?.(); };
  }, [attempt, catalog, slug, lat, lon]);

  useEffect(() => {
    if (!worldLoaded || lat === undefined || lon === undefined) return;
    const enriched = catalog.at({ lat, lon });
    if (enriched) publish(current => current.kind === 'ready' ? launchDetails(catalog, enriched, current.site) : current);
  }, [catalog, lat, lon, worldLoaded]);

  useEffect(() => {
    if (result.kind !== 'error') return;
    window.addEventListener('online', retrySite);
    return () => window.removeEventListener('online', retrySite);
  }, [result.kind, retrySite]);

  return { result, retrySite };
}
