/**
 * Shares something expensive between everyone who asks for the same key, and
 * frees it when the last of them lets go.
 */
export class SharedCache<T> {
  private readonly entries = new Map<string, { value: T; users: number }>();

  constructor(private readonly free: (value: T) => void) {}

  acquire(key: string, create: () => T): { value: T; release: () => void } {
    let entry = this.entries.get(key);
    if (!entry) this.entries.set(key, (entry = { value: create(), users: 0 }));
    entry.users++;
    let held = true;
    return {
      value: entry.value,
      release: () => {
        if (!held) return;
        held = false;
        if (--entry.users === 0) {
          this.entries.delete(key);
          this.free(entry.value);
        }
      },
    };
  }

  get size(): number {
    return this.entries.size;
  }
}
