// Where each saved area stands, as both apps list and mark it.
import type { GeographicBounds } from '@av/contracts/geometry';
import { covers } from './cover';
import type { PacksState } from './session';
import { keptUntil, packWhole, servedBuilds, type Pack } from './store';

/** Where a pack stands: downloading, waiting its turn, whole, or stopped short of whole with nothing running. */
export type PackStatus = 'active' | 'waiting' | 'whole' | 'stopped';

/**
 * `pack`'s status in `state`. Whole needs a `serving` worker, which serves what is stored on the next load: without one
 * (a registration that failed, or one still installing) nothing draws offline.
 */
export const packStatus = (pack: Pack, state: PacksState, now: number, served: ReadonlyMap<string, string>, serving: boolean, airspaceTag: string): PackStatus =>
  state.active?.id === pack.id ? 'active' : serving && packWhole(pack, airspaceTag, now, served) ? 'whole' : state.busy ? 'waiting' : 'stopped';

const ORDER: readonly PackStatus[] = ['active', 'waiting', 'stopped', 'whole'];
/** The list's order: what is downloading, what waits, what stopped, then the newest area first. */
export const listOrder = (packs: readonly Pack[], status: (pack: Pack) => PackStatus): Pack[] =>
  [...packs].sort((a, b) => ORDER.indexOf(status(a)) - ORDER.indexOf(status(b)) || b.createdAt - a.createdAt);

/** The frame the last press of Download took (its bounds joined), and the pack it made. */
export interface Kept { readonly frame: string; readonly id: string }
/**
 * What already covers `frame`: the pack it was downloaded as (`kept`), or a covering area that downloads or never held a
 * run, with its status; `waiting` between a press and the pack's first listing; `whole` inside whole areas together; else null.
 */
export function covering(state: PacksState, frame: GeographicBounds, kept: Kept | null, now: number, served: ReadonlyMap<string, string>, serving: boolean, airspaceTag: string): { readonly pack?: Pack; readonly status: PackStatus } | null {
  const { packs, busy } = state, pressed = kept?.frame === frame.join(), whole = (pack: Pack) => packWhole(pack, airspaceTag, now, served);
  const pack = (pressed ? packs.find(({ id }) => id === kept!.id) : undefined)
    ?? packs.find(pack => !whole(pack) && (busy || !pack.builds.some(build => build.held)) && covers([pack.bounds], frame));
  if (pack) return { pack, status: packStatus(pack, state, now, served, serving, airspaceTag) };
  if (pressed) return { status: 'waiting' };
  return serving && covers(packs.filter(whole).map(pack => pack.bounds), frame) ? { status: 'whole' } : null;
}

/** Maximum delay for a single `setTimeout` call (32-bit signed integer limit). */
export const MAX_TIMER_MS = 2_147_483_647;
/** Next route cap, last forecast hour or expiry across `packs` after `now`, or null when none remain. */
export function nextExpiry(packs: readonly Pack[], now: number): number | null {
  let next = Infinity;
  for (const pack of packs) {
    let maxHeldThrough = -Infinity;
    for (const build of pack.builds) {
      if (build.held) {
        const expireAt = keptUntil(build);
        if (expireAt <= now) continue;
        if (build.throughMs > maxHeldThrough) maxHeldThrough = build.throughMs;
        if (expireAt < next) next = expireAt;
        const routeEnd = build.routeDays?.throughMs;
        if (routeEnd !== undefined && routeEnd > now && routeEnd < next) next = routeEnd;
      } else if (build.throughMs > now && build.throughMs < next) {
        next = build.throughMs;
      }
    }
    const pastAt = maxHeldThrough + 1;
    if (pastAt > now && pastAt < next) next = pastAt;
  }
  return Number.isFinite(next) ? next : null;
}

/** `12Z` for a cycle's ISO time, or null when it does not parse. */
export const formatCycle = (cycle: string): string | null => {
  const hour = new Date(cycle).getUTCHours();
  return Number.isFinite(hour) ? `${String(hour).padStart(2, '0')}Z` : null;
};

/** The pack's own cycle label (e.g. `12Z`) when it holds a live run that differs from the served one. */
export const fallbackCycle = (pack: Pack, packs: readonly Pack[], now: number, served: ReadonlyMap<string, string> = servedBuilds(packs, now)): string | null => {
  const live = pack.builds.filter(build => build.held && keptUntil(build) > now);
  const satisfied = new Set(live.filter(build => served.get(build.model) === build.buildId).map(build => build.model));
  const fallback = live.filter(build => !satisfied.has(build.model));
  if (!fallback.length) return null;
  const newest = fallback.reduce((best, build) => (build.cycle > best.cycle || (build.cycle === best.cycle && (build.heldAt ?? 0) > (best.heldAt ?? 0)) ? build : best));
  return formatCycle(newest.cycle);
};
