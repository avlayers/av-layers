/**
 * Keeps the areas of starred launches and of the kept route, and brings every area up to date when new runs arrive, with the rules of
 * v1's `pack-wiring.ts`: 4 s after the first forecast, back at the front after 30 min, and when the policy or the link allows it again.
 */
import { MINUTE_MS } from '@av/air/math';
import { launchPack } from '@av/packs/ids';
import { iosBrowserTab, keepToasted } from '@av/packs/keep';
import { autoDownload, readPolicy } from '@av/packs/policy';
import type { Packs, SavedPlaces } from '@av/packs/session';
import { packWhole, servedBuilds } from '@av/packs/store';
import { PACKS_KEY } from '@av/versions';
import type { OfflineHost } from './index.ts';

/** How long after the first forecast the areas are checked for new runs, ms. */
const SYNC_DELAY_MS = 4000;
/** How long after a check the page, back at the front, checks again: models publish hours apart. */
const REFRESH_MS = 30 * MINUTE_MS;
/** Told once, in an iOS browser tab, when its first area appears: Safari may clear what a tab stores. */
export const KEEP_TEXT = 'Add to Home Screen, download there';

/** The areas that follow saved places, in the order that picks them, and their names. */
function followed({ launches, route }: SavedPlaces): { readonly ids: string; readonly names: string } {
  /* the session drops a launch near a pole, as `inRange` in `@av/packs/session` */
  const kept = launches.filter(({ lat }) => Math.abs(lat) < 84);
  return { ids: JSON.stringify([kept.map(launchPack), route]), names: kept.map(({ name }) => name).join('\n') };
}

interface FollowOptions {
  readonly packs: Packs;
  readonly host: OfflineHost;
  readonly airspaceTag: string;
  /** Resolves once the first forecast is on screen. */
  readonly shown: Promise<void>;
  readonly now: () => number;
}
/** Starts following; returns what the pilot's own Download calls first, and the stop. */
export function follow({ packs, host, airspaceTag, shown, now }: FollowOptions) {
  let checked = now();
  let passes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = followed(host.saved());
  /* the first area of this device, in an iOS tab: told once, after the pilot asked for one */
  let isArmed = false;
  const isAuto = (): boolean => autoDownload(readPolicy(host.settings.read), host.link());
  const isTracked = (): boolean => {
    const { launches, route } = host.saved();
    return host.settings.read(PACKS_KEY) === '1' || launches.length > 0 || route !== null;
  };
  const arm = (): void => {
    if (host.settings.read(PACKS_KEY) !== '1' && !packs.state().packs.length) isArmed = true;
  };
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
  const isQuiet = (): boolean => passes === 0 && packs.progress() === null;
  const later = (): void => {
    clearTimeout(timer);
    timer = setTimeout(check, SYNC_DELAY_MS);
  };
  /* a busy check comes back until the running download ends, unless the link stops allowing it */
  function check(): boolean {
    if (!isTracked() || !isAuto()) return false;
    if (!isQuiet()) {
      later();
      return false;
    }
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
  const unwatch = host.watch({
    link: () => (isAuto() ? resume(true) : packs.cancel(true)),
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
  /* a star made before the engine ran lists its area at once where the link allows no download */
  if (host.saved().launches.length && !isAuto()) begin(() => packs.retitle(host.saved()));
  void shown.then(() => {
    if (!isStopped && isTracked() && isAuto()) later();
  });
  packs.subscribe(({ packs: held }) => {
    if (!isArmed || !held.length) return;
    isArmed = false;
    if (keepToasted(iosBrowserTab(), 0)) host.tell(KEEP_TEXT);
  });
  return {
    /** Before the pilot's own Download. */
    asked: arm,
    stop(): void {
      isStopped = true;
      clearTimeout(timer);
      unwatch();
    }
  };
}
