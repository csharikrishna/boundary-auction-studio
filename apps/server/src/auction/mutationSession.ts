import type { BidTickDelta } from "../types.js";
import type { EngineAuditEvent, StagedGeneralBuffer } from "./engineTypes.js";

export type TradeBuffer = { roomId: string; events: EngineAuditEvent[] };
export type BidBuffer = TradeBuffer & { delta?: BidTickDelta };
type ActiveMutation =
  | { kind: "trade"; buffer: TradeBuffer }
  | { kind: "bid"; buffer: BidBuffer }
  | { kind: "general"; buffer: StagedGeneralBuffer };

/**
 * Exactly one synchronous candidate may exist per engine. Buffers are scoped
 * to its room and never published directly until the coordinator commits.
 */
export class MutationSession {
  private active: ActiveMutation | null = null;

  assertIdle(): void {
    if (this.active) throw new Error("Nested auction mutation is not supported.");
  }

  /** A specialized candidate must not execute a command outside its write set. */
  assertCommand(roomId: string, kind: ActiveMutation["kind"]): void {
    if (!this.active) return;
    if (this.active.buffer.roomId !== roomId.trim().toUpperCase()) {
      throw new Error("Cross-room mutation is not supported during staging.");
    }
    if (this.active.kind !== "general" && this.active.kind !== kind) {
      throw new Error("Command is outside the staged mutation write set.");
    }
  }

  get trade(): TradeBuffer | null {
    return this.active?.kind === "trade" ? this.active.buffer : null;
  }

  get bid(): BidBuffer | null {
    return this.active?.kind === "bid" ? this.active.buffer : null;
  }

  get general(): StagedGeneralBuffer | null {
    return this.active?.kind === "general" ? this.active.buffer : null;
  }

  setTrade(buffer: TradeBuffer | null): void {
    this.replace("trade", buffer ? { kind: "trade", buffer } : null);
  }

  setBid(buffer: BidBuffer | null): void {
    this.replace("bid", buffer ? { kind: "bid", buffer } : null);
  }

  setGeneral(buffer: StagedGeneralBuffer | null): void {
    this.replace("general", buffer ? { kind: "general", buffer } : null);
  }

  private replace(kind: ActiveMutation["kind"], next: ActiveMutation | null): void {
    if (next) this.assertIdle();
    else if (this.active?.kind !== kind) throw new Error("Mutation buffer ownership mismatch.");
    this.active = next;
  }

  bufferAudit(roomId: string, event: EngineAuditEvent): boolean {
    const buffer = this.active?.buffer;
    if (!buffer || buffer.roomId !== roomId) return false;
    buffer.events.push(event);
    return true;
  }
}
