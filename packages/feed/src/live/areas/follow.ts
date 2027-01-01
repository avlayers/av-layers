/**
 * Keeps the areas of starred launches and of the kept route, and brings every area up to date when new runs arrive, with the rules of
 * v1's `pack-wiring.ts`: 4 s after the first forecast, back at the front after 30 min, and when the policy or the link allows it again.
 */
import { MINUTE_MS } from '@av/air/math';
import { launchPack, ROUTE_PACK } from '@av/packs/ids';
import { iosBrowserTab, keepToasted } from '@av/packs/keep';
import { autoDownload, readPolicy, type SyncPolicy } from '@av/packs/policy';
import { inRange, type AreaPacks, type SavedPlaces } from '@av/packs/session';
import { packWhole, servedBuilds } from '@av/packs/store';
import { PACKS_KEY, POLICY_KEY } from '@av/versions';
import type { OfflineHost } from './index.ts';

/** How long after the first forecast the areas are checked for new runs, ms. */
const SYNC_DELAY_MS = 4000;
/** How long after a check the page, back at the front, checks again: models publish hours apart. */
const REFRESH_MS = 30 * MINUTE_MS;
/** Told once, in an iOS browser tab, when its first area appears: Safari may clear what a tab stores. */
export const KEEP_TEXT = 'Add to Home Screen, download there';

/** The areas that follow saved places, in the order that picks them, and their names. */
function followed({ launches, route }: SavedPlaces): { readonly ids: string; readonly names: string } {
  const kept = launches.filter(inRange);
  return { ids: JSON.stringify([kept.map(launchPack), route]), names: kept.map(({ name }) => name).join('\n') };
}

// Tell the pilot once, after they ask for the first area on this device.
function firstAreaNotice(packs: AreaPacks, host: OfflineHost) {
  let isArmed = false;
  packs.subscribe(({ packs: held }) => {
    if (!isArmed || !held.length) return;
    isArmed = false;
    if (keepToasted(iosBrowserTab(), 0)) host.tell(KEEP_TEXT);
  });
  return (): void => {
    if (host.settings.read(PACKS_KEY) !== '1' && !packs.state().packs.length) isArmed = true;
  };
}

/** A star or a kept route. */
const hasPlaces = ({ launches, route }: SavedPlaces): boolean => launches.length > 0 || route !== null;
const isTracked = (host: OfflineHost): boolean => host.settings.read(PACKS_KEY) === '1' || hasPlaces(host.saved());

/** v1's `route(awake)`: a kept route downloads at once, also under Manual; a dropped one, and any offline, only reconcile. */
function routeWork(packs: AreaPacks, host: OfflineHost): () => Promise<void> {
  const saved = host.saved();
  return saved.route === null || host.link().offline
    ? () => packs.retitle(saved)
    : () => packs.sync(saved, true, ROUTE_PACK);
}
interface FollowOptions {
  readonly packs: AreaPacks;
  readonly host: OfflineHost;
  readonly airspaceTag: string;
  /** Resolves once the first forecast is on screen. */
  readonly shown: Promise<void>;
  readonly now: () => number;
  readonly changed: () => void;
}
/** Follows the saved places and applies policy changes from this tab and other tabs. */
export function follow({ packs, host, airspaceTag, shown, now, changed }: FollowOptions) {
  let checked = now();
  let passes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = followed(host.saved());
  const arm = firstAreaNotice(packs, host);
  const isAuto = (): boolean => autoDownload(readPolicy(host.settings.read), host.link());
  /* a check from the timer or the link leaves a running pass alone: starting again would abort it */
  const begin = (work: () => Promise<void>): void => {
    checked = now();
    passes++;
    void work()
      .catch(() => {})
      .finally(() => passes--);
  };
  /* on a metered link or offline a star only lists and names its area, without a download */
  const sync = (): void => {
    clearTimeout(timer);
    begin(() => (isAuto() ? packs.sync(host.saved()) : packs.retitle(host.saved())));
  };
  const later = (): false => {
    clearTimeout(timer);
    timer = setTimeout(check, SYNC_DELAY_MS);
    return false;
  };
  /* a busy check comes back until the running download ends, unless the link stops allowing it */
  function check(): boolean {
    if (!isTracked(host) || !isAuto() || packs.state().failed === 'full') return false;
    if (passes > 0 || packs.state().busy) return later();
    sync();
    return true;
  }
  /** Picks up an area that stopped short, or, with `isAnew`, looks for new runs. */
  const resume = (isAnew: boolean): void => {
    const { packs: held, busy, failed } = packs.state();
    if (busy || failed === 'full' || !isAuto()) return;
    const at = now();
    const served = !isAnew && !failed ? servedBuilds(held, at) : undefined;
    if (isAnew || failed || held.some(pack => !packWhole(pack, airspaceTag, at, served))) sync();
  };
  const link = (): void => {
    if (!isAuto()) packs.cancel(true);
    else if (packs.state().busy) later();
    else resume(true);
    changed();
  };
  const unwatch = host.watch({
    link,
    front: () => {
      if (now() - checked <= REFRESH_MS || !check()) resume(false);
    },
    saved() {
      const next = followed(host.saved());
      if (next.ids !== last.ids) {
        if (host.saved().launches.length) arm();
        sync();
      } else if (next.names !== last.names) begin(() => packs.retitle(host.saved()));
      last = next;
    }
  });
  let isStopped = false;
  /* a star, or a kept route edited while the engine loaded, lists its area at once where the link allows no download */
  if (hasPlaces(host.saved()) && !isAuto()) begin(() => packs.retitle(host.saved()));
  void shown.then(() => {
    if (!isStopped && isTracked(host) && isAuto()) later();
  });
  return {
    /** Before the pilot's own Download. */
    asked: arm,
    routeKept(edited = false): void {
      last = followed(host.saved());
      if (!edited && host.saved().route) arm();
      void (edited ? sync() : begin(routeWork(packs, host)));
    },
    choose(policy: SyncPolicy): void {
      if (policy === readPolicy(host.settings.read)) return;
      host.settings.write(POLICY_KEY, policy);
      if (policy === readPolicy(host.settings.read)) link();
    },
    stop(): void {
      isStopped = true;
      clearTimeout(timer);
      unwatch();
    }
  };
}
