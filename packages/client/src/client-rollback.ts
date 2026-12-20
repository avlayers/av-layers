import { BUILD_ID_PATTERN, MAX_RETAINED_BUILDS, MODEL_ID_PATTERN, WITHDRAWAL_TTL_MS } from '@av/contracts/format';
import type { ModelPointer } from '@av/contracts/publication';
import type { PinnedBuild } from './client-types.ts';

export interface Rollback {
  readonly model: string;
  readonly latestBuildId?: string | undefined;
  readonly rolledBackFrom?: readonly string[] | undefined;
  readonly activation?: ModelPointer['activation'];
}

/** The first two fields stay readable by old offline clients. A target matching its ID is a restoration. */
export type Decision = [id: string, until: number, model?: string, order?: ModelPointer['activation'], target?: string];
export type Decisions = Map<string, Decision>;

const validId = (id: unknown) => typeof id === 'string' && BUILD_ID_PATTERN.test(id) && !id.includes('..');

/** The worker reads discovery without importing the manifest schema. */
export function latestPointer(body: unknown, model: string) {
  const { pointer: p, manifest: m } = body as { pointer?: ModelPointer; manifest?: PinnedBuild['manifest'] };
  const retained = Array.isArray(p?.retained) && p.retained.find(r => r?.buildId === p.latestBuildId);
  if (p?.model === model && m?.model === model && p.latestBuildId === m.buildId && retained
    && retained.cycle && retained.cycle === m.cycle && retained.expiresAt && retained.expiresAt === m.expiresAt
    && retained.manifestKey === `builds/${model}/${m.buildId}/manifest.json`) return p;
}

/** A legacy withdrawal remains blocked until expiry. At equal order a withdrawal wins. */
export function mergeDecision(state: Decisions, decision: Decision, key = decision[0]): boolean {
  const [id, , model, order, target] = decision, old = state.get(key);
  if (old) {
    const prior = old[3];
    if (!prior || (old[2] && model && old[2] !== model)) return false;
    if (order) {
      const diff = order[0] - prior[0] || order[1] - prior[1];
      if (diff < 0 || (!diff && (target === id || old[4] !== id))) return false;
    }
  }
  state.set(key, decision);
  return true;
}

export function expireDecisions(state: Decisions, now: number) {
  for (const [id, decision] of state) if (decision[1] <= now) state.delete(id);
}

/** Ignore omissions. Order applies independently to each build the rollback touched. */
export function rollbackDecisions(row: Rollback | undefined, now: number): Decision[] {
  if (!row) return [];
  const { model, rolledBackFrom: ids, latestBuildId: target, activation: order } = row;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RETAINED_BUILDS || typeof model !== 'string'
    || !MODEL_ID_PATTERN.test(model) || !target || !validId(target) || ids.includes(target) || !ids.every(validId)
    || (order !== undefined && (!Array.isArray(order) || order.length !== 2 || !order.every(n => Number.isSafeInteger(n) && n > 0)))) return [];
  return (order ? [...ids, target] : ids).map(id => [id, now + WITHDRAWAL_TTL_MS, model, order, target]);
}

/** A page's catalog, latest and committed device snapshots share one order. */
export class RollbackHistory {
  private readonly decisions: Decisions = new Map();
  readonly withdrawn = new Map<string, string | undefined>();
  revision = 0;
  private readonly listeners = new Set<(model: string | undefined) => void>();

  isWithdrawn(model: string, id: string) {
    const d = this.decisions.get(id) ?? this.decisions.get(model + '/' + id);
    return !!d && d[4] !== id;
  }

  onWithdrawal(listener: (model: string | undefined) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  merge(entries: Iterable<Decision>, now: number) {
    const size = this.decisions.size;
    expireDecisions(this.decisions, now);
    let changed = size !== this.decisions.size;
    const notify = new Set<string | undefined>();
    for (const d of entries) {
      const [id, until, model, , target] = d;
      const key = model ? model + '/' + id : id;
      const prior = this.decisions.get(key);
      if (until <= now || !mergeDecision(this.decisions, d, key)) continue;
      changed = true;
      if (target !== id && (!prior || prior[4] === id)) notify.add(model);
    }
    if (!changed) return;
    // Model-specific and legacy withdrawals of the same ID can expire in either order.
    this.withdrawn.clear();
    for (const [id, , , , target] of this.decisions.values()) {
      if (target !== id) this.withdrawn.set(id, target);
    }
    this.revision++;
    for (const model of notify) for (const listener of this.listeners) listener(model);
  }

  observe(row: Rollback, now: number) {
    if (row.rolledBackFrom?.length) this.merge(rollbackDecisions(row, now), now);
  }
}
