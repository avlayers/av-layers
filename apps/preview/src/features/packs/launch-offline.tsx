import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { PACK_POLICY, syncPolicy } from '../../app/pack-wiring';
import { autoDownload, online, onNetworkChange } from '../../platform/network';
import { browserPacks } from './browser-packs';
import { SHELL_CACHE } from './pack-flag';
import { launchPack } from './pack-ids';
import { hasPoint, keptUntil, openPackStore, pointKey, servedBuilds, type Pack } from './pack-store';
import { SITE_TILES } from '../sites/site-tiles';
import type { Site } from '../sites/site-catalog';
import { parseSpotSlug } from '../sites/site-slug';

export async function savedLaunch(slug: string): Promise<Site | null> {
  const db = await openPackStore();
  try {
    const spot = parseSpotSlug(slug);
    for (const pack of await db.getAll('packs')) {
      const detail = pack.launch;
      if (detail && (spot ? pointKey(spot) === pointKey(detail.site) : detail.slug === slug.toLowerCase())) return detail.site;
    }
    return null;
  } finally { db.close(); }
}

export async function forgetLaunch(api: string, site: Site): Promise<void> {
  const packs = browserPacks(api, () => {});
  try { await packs.remove(launchPack(site)); } finally { packs.dispose(); }
}

async function ready(pack: Pack, all: readonly Pack[], site: Site, buildId?: string): Promise<boolean> {
  if (!pack.launch || !buildId || pack.launch.version !== SITE_TILES.version || !navigator.serviceWorker.controller) return false;
  const now = Date.now(), served = servedBuilds(all, now);
  if (!pack.builds.some(run => run.buildId === buildId && run.held && keptUntil(run) > now && served.get(run.model) === run.buildId)) return false;
  const cache = await caches.open(SHELL_CACHE);
  if (!await cache.match('/launches.html', { ignoreSearch: true })) return false;
  const db = await openPackStore();
  try {
    return await hasPoint(db, buildId, site);
  } finally { db.close(); }
}

export function LaunchDownload({ site, slug, api, starred, buildId }: { site: Site; slug: string; api: string; starred: boolean; buildId?: string }) {
  const [held, setHeld] = useState(false);
  const started = useRef(false);
  const packs = useMemo(() => browserPacks(api, () => {}), [api]);
  const { packs: areas, busy, active, failed } = packs.state.value;
  const id = launchPack(site);
  const start = useCallback((explicit: boolean) => {
    started.current = true;
    void packs.launch({ site, slug, version: SITE_TILES.version }, explicit).catch(() => setHeld(false));
  }, [packs, site, slug]);
  useEffect(() => {
    let live = true;
    const check = () => {
      const area = areas.find(item => item.id === id);
      if (!area) { setHeld(false); return; }
      void ready(area, areas, site, buildId).then(done => { if (live) setHeld(done); }, () => { if (live) setHeld(false); });
    };
    check();
    navigator.serviceWorker.addEventListener('controllerchange', check);
    return () => { live = false; navigator.serviceWorker.removeEventListener('controllerchange', check); };
  }, [areas, id, site, buildId]);
  useEffect(() => {
    const pause = () => { if (!autoDownload(syncPolicy())) packs.cancel(true); };
    const change = (event: StorageEvent) => { if (event.key === PACK_POLICY) pause(); };
    window.addEventListener('storage', change);
    const stop = onNetworkChange(pause);
    window.addEventListener('offline', pause);
    return () => { stop(); window.removeEventListener('offline', pause); window.removeEventListener('storage', change); packs.dispose(); };
  }, [packs]);
  useEffect(() => {
    if (starred && !started.current && autoDownload(syncPolicy())) start(false);
  }, [start, starred]);
  const progress = active?.total ? Math.floor(active.done / active.total * 100) : 0;
  return (
    <button type="button" class="launch-btn" disabled={!busy && (!online.value || held)}
      onClick={() => busy ? packs.cancel() : start(true)}>
      {busy ? `${progress}% · Cancel` : held ? 'Offline ✓' : failed === 'full' ? 'Full · Retry' : failed ? 'Retry' : 'Download'}
    </button>
  );
}
