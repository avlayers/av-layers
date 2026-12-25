/** Keeps what was made for a question: the same question gets the very same answer, so a screen can tell that nothing changed. */
export class Kept<T> {
  private readonly all = new Map<string, T>();
  private readonly most: number;
  /** Starts afresh when it holds `most`. */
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
