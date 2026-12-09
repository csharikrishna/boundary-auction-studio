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

/** FIFO per room with fair round-robin admission. Failed heads block only their own room. */
export class RoomAuditQueue<T extends { roomId: string }> {
  private rooms = new Map<string, { queue: AuditQueue<T>; failures: number; retryAt: number }>();
  private count = 0;
  private size = 0;
  constructor(private readonly sizeOf: (value: T) => number) {}
  get length() { return this.count; }
  get bytes() { return this.size; }
  get failedRooms() { return [...this.rooms.values()].filter(room => room.failures > 0).length; }
  roomUsage(id: string) {
    const q = this.rooms.get(id)?.queue;
    return { length: q?.length ?? 0, bytes: q?.bytes ?? 0 };
  }
  push(value: T) {
    let room = this.rooms.get(value.roomId);
    if (!room) {
      room = { queue: new AuditQueue(this.sizeOf), failures: 0, retryAt: 0 };
      this.rooms.set(value.roomId, room);
    }
    const before = room.queue.bytes;
    room.queue.push(value);
    this.size += room.queue.bytes - before;
    this.count++;
  }
  next(now: number, maxItems: number, maxBytes: number): { id: string; entries: T[] } | null {
    for (const [id, room] of this.rooms) {
      if (room.retryAt > now) continue;
      this.rooms.delete(id); this.rooms.set(id, room);
      return { id, entries: room.queue.peekBatch(maxItems, maxBytes) };
    }
    return null;
  }
  acknowledge(id: string, count: number) {
    const room = this.rooms.get(id);
    if (!room) return;
    const before = room.queue.bytes;
    for (let i = 0; i < count && room.queue.length; i++) { room.queue.shift(); this.count--; }
    this.size -= before - room.queue.bytes;
    room.failures = 0; room.retryAt = 0;
    if (!room.queue.length) this.rooms.delete(id);
  }
  fail(id: string, now: number) {
    const room = this.rooms.get(id);
    if (!room) return;
    room.failures++;
    room.retryAt = now + Math.min(30000, 500 * 2 ** Math.min(room.failures, 6));
  }
}
