/** The app's part of offline areas, which the engine of the live feed loads with itself. */
import { decodeRoute } from '@av/client/route/model';
import type { OfflineHost } from '@av/feed/live';
import {
  keptRoute,
  normalizePlace,
  parseSites,
  RECENT_SITES,
  sameSavedSpot,
  withSite,
  type SavedPlace
} from '@av/packs/places';
import { watchPolicy } from '@av/packs/policy';
import { isOnWifi, isSavingData, knowsWifi, S, toast, UNNAMED, watch } from '@av/state';
import { localStore, read, write } from '@av/state/store';
import { PACKS_KEY, RECENT_SITES_KEY, SHELL_CACHE } from '@av/versions';
import { holdReloads } from './reload.ts';
import { container } from './worker.ts';

/** A worker serving v1 may still be missing v2. Each download gives it another chance to store the shell. */
let onServing: (() => void) | null = null;
let pending: MessagePort | undefined;
let ready = false;
function checkShell(download: boolean): void {
  pending?.close();
  if (ready) {
    ready = false;
    onServing?.();
  }
  const worker = container()?.controller;
  if (!worker || !onServing) return;
  const { port1, port2 } = new MessageChannel();
  pending = port1;
  port1.onmessage = ({ data }) => {
    port1.close();
    if (pending !== port1 || worker !== container()?.controller || !data) return;
    ready = true;
    onServing?.();
  };
  try {
    worker.postMessage(download ? 'v2-save' : 'v2-shell', [port2]);
  } catch {
    /* a redundant worker has already been replaced */
    port1.close();
  }
}
const check = (): void => checkShell(false);
function watchServing(listen: (() => void) | null): void {
  onServing = listen;
  container()?.[listen ? 'addEventListener' : 'removeEventListener']('controllerchange', check);
  check();
}
/**
 * For offline areas: registers the worker, which claims the page, even on a metered link. Switched off, the page forgets its areas and
 * removes the worker and the app it stored.
 */
async function keepAreas(wanted: boolean): Promise<void> {
  const serviceWorker = container();
  if (!serviceWorker) return;
  /* the engine asks only after the site's switch said yes */
  if (wanted) {
    await serviceWorker.register('/sw.js', { scope: '/' });
    checkShell(true);
    return;
  }
  write(localStore(), PACKS_KEY, null);
  for (const registration of await serviceWorker.getRegistrations()) await registration.unregister();
  await caches.delete(SHELL_CACHE);
}

const settings: OfflineHost['settings'] = {
  read: key => read(localStore(), key),
  write: (key, value) => void write(localStore(), key, value)
};
/** The stars as v1 reads them from `SAVED_PLACES_KEY`, latest first. */
function starred(): SavedPlace[] {
  const places: SavedPlace[] = [];
  for (const { name, lat, lon, kind } of S.saved) {
    const place = normalizePlace({ name: name.trim() || UNNAMED, lat, lon, ...(kind === 'pin' ? { own: true } : {}) });
    if (place && !places.some(other => sameSavedSpot(other, place))) places.push(place);
  }
  return places;
}
const saved: OfflineHost['saved'] = () => {
  const route = keptRoute(settings.read, settings.write);
  return {
    launches: starred(),
    recent: parseSites(settings.read(RECENT_SITES_KEY)),
    route: route === null ? null : decodeRoute(route)
  };
};
/** Keeps the launches opened lately, as v1 does: their Windgrams join the areas they lie in. */
function opened(): void {
  const site = S.site;
  if (site?.kind !== 'launch') return;
  const list = withSite(parseSites(settings.read(RECENT_SITES_KEY)), site).slice(0, RECENT_SITES);
  settings.write(RECENT_SITES_KEY, JSON.stringify(list));
}
const watchAll: OfflineHost['watch'] = on => {
  let stars = S.saved;
  let site = S.site;
  const front = (): void => void (document.visibilityState === 'visible' && on.front());
  if (site) opened();
  const stopCommands = watch(() => {
    if (S.site !== site) {
      site = S.site;
      opened();
    }
    if (S.saved === stars) return;
    stars = S.saved;
    on.saved();
  });
  const stopPolicy = watchPolicy(on.link);
  const link = (navigator as Navigator & { readonly connection?: EventTarget }).connection;
  link?.addEventListener('change', on.link);
  document.addEventListener('visibilitychange', front);
  return () => {
    stopCommands();
    stopPolicy();
    link?.removeEventListener('change', on.link);
    document.removeEventListener('visibilitychange', front);
  };
};

let stop = async (): Promise<void> => {};
/** Stops every download and closes the database of the areas, if the engine runs. */
export const stopAreas = (): Promise<void> => stop();

export const host: OfflineHost = {
  worker: keepAreas,
  serving: () => ready,
  watchServing,
  settings,
  knowsWifi: knowsWifi(),
  holdReloads,
  stopWith: given => {
    stop = given;
  },
  saved,
  link: () => ({ offline: navigator.onLine === false, constrained: isSavingData(), wifi: isOnWifi() }),
  watch: watchAll,
  tell: text => toast('save', text)
};
