/** FIFO with amortized O(1) removal and immediate release of consumed object references. */
export class AuditQueue<T> {
  private entries: Array<{ value: T; bytes: number } | undefined> = [];
  private head = 0;
  private queuedBytes = 0;
  constructor(private readonly sizeOf: (value: T) => number = () => 0) {}
  get length() { return this.entries.length - this.head; }
  /** Logical payload estimate; not exact JS heap usage. */
  get bytes() { return this.queuedBytes; }
  push(value: T) {
    const bytes = Math.max(0, this.sizeOf(value));
    this.entries.push({ value, bytes });
    this.queuedBytes += bytes;
  }
  peek(): T | undefined { return this.entries[this.head]?.value; }
  peekBatch(maxItems: number, maxBytes: number): T[] {
    const out: T[] = [];
    let bytes = 0;
    for (let i = this.head; i < this.entries.length && out.length < maxItems; i++) {
      const entry = this.entries[i]!;
      // An oversized head is still attempted; it must never be silently discarded.
      if (out.length && bytes + entry.bytes > maxBytes) break;
      out.push(entry.value);
      bytes += entry.bytes;
    }
    return out;
  }
  shift(): T | undefined {
    if (!this.length) return undefined;
    const entry = this.entries[this.head]!;
    this.queuedBytes -= entry.bytes;
    this.entries[this.head++] = undefined;
    if (this.head === this.entries.length) { this.entries = []; this.head = 0; }
    else if (this.head >= 256 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head); this.head = 0;
    }
    return entry.value;
  }
}
