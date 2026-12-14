/** In-memory count of chat messages per tenant per UTC day (resets on restart). */
export class DailyMessageCounter {
  private readonly counts = new Map<string, number>();
  private day = '';

  constructor(private readonly now: () => number = Date.now) {}

  /** Counts one message for `tenant`; false (and not counted) when `limit` (> 0) is already reached. A limit of 0 is off (nothing is counted). */
  take(tenant: string, limit: number): boolean {
    const today = new Date(this.now()).toISOString().slice(0, 10);

    if (today !== this.day) {
      this.counts.clear();
      this.day = today;
    }

    if (limit <= 0) return true;

    const used = this.counts.get(tenant) ?? 0;

    if (used >= limit) return false;

    this.counts.set(tenant, used + 1);

    return true;
  }
}
