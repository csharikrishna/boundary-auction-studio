/** A bounded LRU tied to the current credential scope and request generation. */
type RequestToken = { scope: string; generation: number };

export class ScopedPoolCache<T> {
  private scope = "";
  private generation = 0;
  private readonly entries = new Map<string, { revision: number; value: T }>();

  constructor(private readonly capacity = 40) {}

  begin(scope: string): RequestToken {
    if (scope !== this.scope) {
      this.entries.clear();
      this.scope = scope;
    }
    return { scope, generation: ++this.generation };
  }

  invalidate(): void { this.generation++; }

  isCurrent(token: RequestToken): boolean {
    return token.scope === this.scope && token.generation === this.generation;
  }

  get(token: RequestToken, key: string, revision: number): T | undefined {
    if (!this.isCurrent(token) || revision <= 0) return undefined;
    const entry = this.entries.get(key);
    if (!entry || entry.revision !== revision) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  put(token: RequestToken, key: string, revision: number, value: T): void {
    if (!this.isCurrent(token) || this.capacity <= 0) return;
    this.entries.delete(key);
    while (this.entries.size >= this.capacity) {
      const first = this.entries.keys().next().value;
      if (first === undefined) break;
      this.entries.delete(first);
    }
    this.entries.set(key, { revision, value });
  }
}

/** Match the actual REST transport's credential inputs; never log this value. */
export function poolCredentialScope(roomId: string, local: Pick<Storage, "getItem">, session: Pick<Storage, "getItem">): string {
  try {
    const id = roomId.toUpperCase();
    return JSON.stringify([local.getItem(`boundary-pid-${id}`) || "", session.getItem(`boundary-access-${id}`) || ""]);
  } catch {
    return "";
  }
}

export function buildPoolScope(
  roomId: string,
  participantId: string,
  enabled: boolean,
  credentialScope: string,
): string {
  return JSON.stringify([roomId, participantId, enabled, credentialScope]);
}

export function selectVisiblePoolData<T>(
  enabled: boolean,
  activeScope: string,
  result: { scope: string; data: T } | null,
): T | null {
  return enabled && result && result.scope === activeScope ? result.data : null;
}
