/** A cache of answers. The same question returns the same object, so views can compare it by identity. */
export class Kept<T> {
  private readonly all = new Map<string, T>();
  private readonly most: number;
  /** Cleared when it holds `most` entries. */
  constructor(most: number) {
    this.most = most;
  }
  of(key: string, make: () => T): T {
    const cached = this.all.get(key);
    if (cached !== undefined) return cached;
    if (this.all.size >= this.most) this.all.clear();
    const made = make();
    this.all.set(key, made);
    return made;
  }
  clear(): void {
    this.all.clear();
  }
}
