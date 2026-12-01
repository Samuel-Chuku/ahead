/** Sliding-window counter per key, in memory (one process; design doc Section 10). */
export class RateLimit {
  private readonly hits = new Map<string, number[]>();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether `key` has room for one more hit (records nothing). */
  check(key: string): boolean {
    const t = this.now();
    return (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs).length < this.max;
  }

  /** Records a hit for `key` and returns true, or returns false (without recording) if the limit is reached. */
  take(key: string): boolean {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(t);
    this.hits.set(key, list);
    return true;
  }
}

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
