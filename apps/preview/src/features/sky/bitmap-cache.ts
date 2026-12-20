import type { PreparationBudget, PreparationLease } from '@av/client';

interface BitmapEntry<T> {
  readonly value: T;
  readonly lease: PreparationLease | null;
}

/**
 * Bounded LRU cache for RGBA and indexed bitmaps leased from `PreparationBudget`.
 * Under budget pressure it evicts oldest offscreen leased entries first; if a new bitmap still
 * does not fit, `set` returns false so the caller can display it without retaining its pixels.
 */
export class BudgetedBitmapCache<T extends { readonly image: Pick<ImageData, 'data'> | null }> {
  private readonly entries = new Map<string, BitmapEntry<T>>();

  constructor(
    private readonly maxEntries: number,
    private readonly category: string,
    private readonly budget?: PreparationBudget
  ) {}

  keys(): IterableIterator<string> { return this.entries.keys(); }

  /** Returns the cached entry for `key`, refreshing its LRU position. */
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /**
   * Retains `value` under `key`, leasing its pixels and retained inputs against `budget` at background priority.
   * Evicts oldest offscreen entries first (then `protectedKey` if still needed) under pressure.
   */
  set(key: string, value: T, protectedKey: string, extraBytes = 0): boolean {
    const existing = this.entries.get(key);
    if (existing) {
      existing.lease?.release();
      this.entries.delete(key);
    }

    const bytes = (value.image?.data.byteLength ?? 0) + extraBytes;
    if (this.entries.size >= this.maxEntries) {
      this.evictOldest(protectedKey, false);
    }

    let lease: PreparationLease | null = null;
    if (this.budget && bytes > 0) {
      lease = this.budget.reserve(this.category, bytes, 'background');
      if (!lease && this.canFitBackground(bytes)) {
        while (!lease && this.evictOldest(protectedKey, true)) {
          lease = this.budget.reserve(this.category, bytes, 'background');
        }
      }
      if (!lease) return false;
    }

    this.entries.set(key, { value, lease });
    return true;
  }

  /** Evicts offscreen leased entries (`key !== keepKey`) in LRU order until `requiredBytes` are freed. */
  relievePressure(requiredBytes = 1, keepKey = ''): number {
    if (requiredBytes <= 0) return 0;
    let freed = 0;
    for (const [key, entry] of [...this.entries]) {
      if (freed >= requiredBytes) break;
      if (key === keepKey || !entry.lease) continue;
      const bytes = entry.lease.bytes;
      entry.lease.release();
      this.entries.delete(key);
      freed += bytes;
    }
    return freed;
  }

  /** Releases all leases and empties the cache. */
  clear(): void {
    for (const entry of this.entries.values()) entry.lease?.release();
    this.entries.clear();
  }

  private canFitBackground(bytes: number): boolean {
    if (!this.budget) return true;
    let leased = 0;
    for (const entry of this.entries.values()) leased += entry.lease?.bytes ?? 0;
    return this.budget.used - leased + bytes <= this.budget.backgroundLimit;
  }

  private evictOldest(protectedKey: string, leasedOnly: boolean): boolean {
    let fallback: string | undefined;
    for (const [key, entry] of this.entries) {
      if (leasedOnly && !entry.lease) continue;
      if (key !== protectedKey) {
        this.delete(key);
        return true;
      }
      fallback ??= key;
    }
    if (fallback !== undefined) {
      this.delete(fallback);
      return true;
    }
    return false;
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.lease?.release();
    this.entries.delete(key);
  }
}
