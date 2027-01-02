import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { automatic, onPolicyChange } from './pack-policy';
import { online } from '../../platform/network';
import { launchPacks } from './browser-packs';
import { hasPacks } from './pack-flag';
import { iosBrowserTab, keepNoted, keepToasted } from '@av/packs/keep';
import { KeepNote } from './keep-note';
import { SHELL_CACHE } from '@av/versions';
import { launchPack } from '@av/packs/ids';
import { hasPoint, keptUntil, packWhole, withPackStore, pointKey, servedBuilds, type Pack } from '@av/packs/store';
import { SITE_TILES } from '@av/client/site-version';
import type { Site } from '../sites/site-catalog';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { parseSpotSlug } from '../sites/site-slug';

export { fromPack, readWithdrawals } from '@av/packs/parent';

export async function savedLaunch(slug: string): Promise<Site | null> {
  return withPackStore(async db => {
    const spot = parseSpotSlug(slug);
    for (const pack of await db.getAll('packs')) {
      const detail = pack.launch;
      if (detail && (spot ? pointKey(spot) === pointKey(detail.site) : detail.slug === slug.toLowerCase())) return detail.site;
    }
    return null;
  });
}

export async function forgetLaunch(api: string, site: Site): Promise<void> {
  const packs = launchPacks(api);
  try { await packs.remove(launchPack(site)); } finally { packs.dispose(); }
}

async function ready(pack: Pack, all: readonly Pack[], site: Site, buildId?: string) {
  if (!pack.launch || !buildId || pack.launch.version !== SITE_TILES.version || !navigator.serviceWorker.controller) return 0;
  const now = Date.now(), served = servedBuilds(all, now);
  const run = pack.builds.find(item => item.buildId === buildId && item.held && served.get(item.model) === buildId);
  if (!run || keptUntil(run) <= now || !packWhole(pack, AIRSPACE_TAG, now, served)) return 0;
  const assets = document.querySelector<HTMLMetaElement>('meta[name="launch-assets"]')?.content;
  const cache = await caches.open(SHELL_CACHE);
  if (!assets || !(await (await cache.match('/launches.html', { ignoreSearch: true }))?.text())?.includes(assets)) return 0;
  const held = new Set((await cache.keys()).map(request => new URL(request.url).pathname));
  if (!assets.split(' ').every(file => held.has(file))) return 0;
  return await withPackStore(async db => {
    for (const build of pack.builds) {
      if (served.get(build.model) !== build.buildId) continue;
      if (!await hasPoint(db, build.buildId, site)) return 0;
    }
    return keptUntil(run);
  }) ?? 0;
}

interface DownloadProps { site: Site; slug: string; api: string; starred: boolean; buildId?: string }

export function LaunchDownload(props: DownloadProps) {
  const [packs, setPacks] = useState<ReturnType<typeof launchPacks>>();
  useLayoutEffect(() => {
    const session = launchPacks(props.api);
    setPacks(session);
    return () => session.dispose();
  }, [props.api]);
  return packs ? <Download {...props} packs={packs} /> : null;
}

function Download({ site, slug, starred, buildId, packs }: DownloadProps & { packs: ReturnType<typeof launchPacks> }) {
  const [held, setHeld] = useState<string>();
  const [toasted, setToasted] = useState(false);
  const started = useRef(false), warned = useRef(false), armed = useRef(false);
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
    // The last known state stands while a check runs, so focus never flickers "Offline ✓" to Download.
    const check = () => {
      const area = areas.find(item => item.id === id), pass = ++epoch;
      window.clearTimeout(timer);
      if (!area) { setHeld(undefined); return; }
      const lost = () => { if (epoch === pass) setHeld(undefined); };
      void ready(area, areas, site, buildId).then(expires => {
        if (epoch !== pass) return;
        if (expires <= Date.now()) { lost(); return; }
        setHeld(buildId);
        timer = window.setTimeout(check, expires - Date.now());
      }, lost);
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
  useEffect(() => {
    const sync = () => {
      if (!automatic()) {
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
