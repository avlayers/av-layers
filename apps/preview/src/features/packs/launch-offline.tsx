import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { onPolicyChange, syncPolicy } from './pack-policy';
import { autoDownload, online } from '../../platform/network';
import { launchPacks } from './browser-packs';
import { hasPacks } from './pack-flag';
import { iosBrowserTab, keepNoted, keepToasted } from './ios-keep';
import { KeepNote } from './keep-note';
import { SHELL_CACHE } from './pack-shell';
import { launchPack } from './pack-ids';
import { hasPoint, keptUntil, openPackStore, pointKey, servedBuilds, type Pack } from './pack-store';
import { SITE_TILES } from '../sites/site-tiles';
import type { Site } from '../sites/site-catalog';
import { parseSpotSlug } from '../sites/site-slug';

export { openPackStore, withdrawn } from './pack-store';
export { fromPack } from './held-parent';

export async function savedLaunch(slug: string): Promise<Site | null> {
  const db = await openPackStore();
  try {
    const spot = parseSpotSlug(slug);
    for (const pack of await db.getAll('packs')) {
      const detail = pack.launch;
      if (detail && (spot ? pointKey(spot) === pointKey(detail.site) : detail.version === SITE_TILES.version && detail.slug === slug.toLowerCase())) return detail.site;
    }
    return null;
  } finally { db.close(); }
}

export async function forgetLaunch(api: string, site: Site): Promise<void> {
  const packs = launchPacks(api);
  try { await packs.remove(launchPack(site)); } finally { packs.dispose(); }
}

async function ready(pack: Pack, all: readonly Pack[], site: Site, buildId?: string) {
  if (!pack.launch || !buildId || pack.launch.version !== SITE_TILES.version || !navigator.serviceWorker.controller) return 0;
  const now = Date.now(), served = servedBuilds(all, now);
  const run = pack.builds.find(item => item.buildId === buildId && item.held && served.get(item.model) === buildId);
  if (!run || keptUntil(run) <= now) return 0;
  const assets = document.querySelector<HTMLMetaElement>('meta[name="launch-assets"]')?.content;
  const cache = await caches.open(SHELL_CACHE);
  if (!assets || !(await (await cache.match('/launches.html', { ignoreSearch: true }))?.text())?.includes(assets)) return 0;
  const held = new Set((await cache.keys()).map(request => new URL(request.url).pathname));
  if (!assets.split(' ').every(file => held.has(file))) return 0;
  const db = await openPackStore();
  try {
    return await hasPoint(db, buildId, site) ? keptUntil(run) : 0;
  } finally { db.close(); }
}

export function LaunchDownload({ site, slug, api, starred, buildId }: { site: Site; slug: string; api: string; starred: boolean; buildId?: string }) {
  const [held, setHeld] = useState<string>();
  const [toasted, setToasted] = useState(false);
  const started = useRef(false), warned = useRef(false), armed = useRef(false);
  const packs = useMemo(() => launchPacks(api), [api]);
  const { packs: areas, busy, active, failed } = packs.state.value;
  const id = launchPack(site), tab = iosBrowserTab();
  const start = useCallback((explicit: boolean) => {
    started.current = true;
    if (!warned.current && !hasPacks() && packs.state.peek().packs.length === 0) armed.current = true;
    void packs.launch({ site, slug, version: SITE_TILES.version }, explicit).catch(() => setHeld(undefined));
  }, [packs, site, slug]);
  useEffect(() => {
    if (areas.length === 0) return;
    if (armed.current && !warned.current && keepToasted(iosBrowserTab(), 0)) {
      warned.current = true;
      setToasted(true);
    }
    armed.current = false;
  }, [areas.length]);
  useEffect(() => {
    if (!toasted) return;
    const timer = setTimeout(() => setToasted(false), 3_000);
    return () => clearTimeout(timer);
  }, [toasted]);
  useEffect(() => {
    let epoch = 0, timer: number;
    const check = () => {
      const area = areas.find(item => item.id === id), pass = ++epoch;
      window.clearTimeout(timer);
      setHeld(undefined);
      if (!area) return;
      void ready(area, areas, site, buildId).then(expires => {
        if (epoch !== pass || expires <= Date.now()) return;
        setHeld(buildId);
        timer = window.setTimeout(check, expires - Date.now());
      }, () => {});
    };
    check();
    navigator.serviceWorker.addEventListener('controllerchange', check);
    window.addEventListener('focus', check);
    return () => {
      epoch++;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', check);
      window.removeEventListener('focus', check);
    };
  }, [areas, id, site, buildId]);
  useEffect(() => () => packs.dispose(), [packs]);
  useEffect(() => {
    const sync = () => {
      if (!autoDownload(syncPolicy())) {
        started.current = false;
        packs.cancel(true);
      } else if (starred && !started.current && !packs.state.peek().busy) start(false);
    };
    sync();
    return onPolicyChange(sync);
  }, [packs, start, starred]);
  const complete = !!held && held === buildId;
  const progress = active?.total ? Math.floor(active.done / active.total * 100) : 0;
  return (
    <>
      <button type="button" class="launch-btn" disabled={!busy && (!online.value || complete)}
        onClick={() => busy ? packs.cancel() : start(true)}>
        {busy ? `${progress}% · Cancel` : complete ? 'Offline ✓' : failed === 'full' ? 'Full · Retry' : failed ? 'Retry' : 'Download'}
      </button>
      <KeepNote shown={keepNoted(tab, areas.length)} class="launch-keep" />
      <KeepNote shown={toasted} class="launch-keep-toast" role="status" />
    </>
  );
}
