import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import type { NextFunction, Request, Response } from "express";

export interface ResourceSample {
  at: string;
  cpuPct: number;
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  eventLoopP50Ms: number;
  eventLoopP95Ms: number;
  inBytesPerSec: number;
  outBytesPerSec: number;
  activeRooms: number;
  activeSockets: number;
}

export interface RenderFreeTierStatus {
  tier: "render-free";
  status: "ok" | "warn" | "critical";
  limits: {
    ramMb: number;
    ramWarnMb: number;
    outboundMonthlyGb: number;
    avgOutboundKbpsCap: number;
  };
  warnings: string[];
  projectedMonthlyOutboundGb: number;
}

export interface ResourceSnapshot {
  uptimeSec: number;
  current: ResourceSample;
  totals: {
    inBytes: number;
    outBytes: number;
    httpRequests: number;
    wsBroadcastBytes: number;
    supabaseRequestBodyBytes: number;
    voiceProviderRequestBodyBytes: number;
    measurement: "logical-payload-estimate";
  };
  renderFreeTier: RenderFreeTierStatus;
  cloudflareOffload: string[];
  history: ResourceSample[];
}

const MAX_HISTORY = 60;
const RENDER_RAM_LIMIT_MB = 512;
const RENDER_RAM_WARN_MB = 384;
const RENDER_RAM_CRIT_MB = 460;
const configuredOutboundGb = Number(process.env.RENDER_OUTBOUND_MONTHLY_GB ?? 5);
const RENDER_OUTBOUND_MONTHLY_GB = Number.isFinite(configuredOutboundGb) && configuredOutboundGb > 0 ? configuredOutboundGb : 5;
const SECONDS_PER_MONTH = 30 * 24 * 3600;

export class ResourceMonitor {
  private readonly startedAt = Date.now();
  private readonly history: ResourceSample[] = [];
  private readonly elDelay: IntervalHistogram;
  private timer: NodeJS.Timeout | null = null;

  private lastSampleAt = Date.now();
  private lastCpu = process.cpuUsage();
  private lastInBytes = 0;
  private lastOutBytes = 0;

  private totalInBytes = 0;
  private totalOutBytes = 0;
  private totalHttpRequests = 0;
  private totalWsBroadcastBytes = 0;
  private voiceProviderRequestBytes = 0;
  private logTick = 0;

  constructor(
    private readonly statsProvider?: () => { activeRooms: number; activeSockets: number },
    private readonly cdnConfigured = false,
    private readonly supabaseOutboundBytes: () => number = () => 0,
  ) {
    this.elDelay = monitorEventLoopDelay({ resolution: 20 });
    this.elDelay.enable();
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.sample(false);
    this.timer = setInterval(() => {
      const snap = this.sample(true);
      this.logTick += 1;
      if (snap.renderFreeTier.status !== "ok" || this.logTick % 5 === 0) {
        const s = snap.current;
        console.info(
          `[resource-monitor] status=${snap.renderFreeTier.status} cpu=${s.cpuPct}% rss=${s.rssMb}MB/512MB heap=${s.heapUsedMb}MB el_p95=${s.eventLoopP95Ms}ms in=${(s.inBytesPerSec / 1024).toFixed(1)}KB/s out=${(s.outBytesPerSec / 1024).toFixed(1)}KB/s proj_out=${snap.renderFreeTier.projectedMonthlyOutboundGb}GB/mo rooms=${s.activeRooms} sockets=${s.activeSockets}`,
        );
      }
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.elDelay.disable();
  }

  recordHttpBandwidth(inBytes: number, outBytes: number): void {
    this.totalHttpRequests += 1;
    if (inBytes > 0) this.totalInBytes += inBytes;
    if (outBytes > 0) this.totalOutBytes += outBytes;
  }

  recordWsBytes(inBytes: number, outBytes: number): void {
    if (inBytes > 0) this.totalInBytes += inBytes;
    if (outBytes > 0) {
      this.totalOutBytes += outBytes;
      this.totalWsBroadcastBytes += outBytes;
    }
  }

  recordVoiceProviderBytes(bytes: number): void {
    if (bytes > 0) { this.voiceProviderRequestBytes += bytes; this.totalOutBytes += bytes; }
  }

  middleware(): (req: Request, res: Response, next: NextFunction) => void {
    return (req: Request, res: Response, next: NextFunction) => {
      const contentLen = Number(req.headers["content-length"] || 0);
      const inBytes = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0;
      let outBytes = 0;

      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      res.write = ((chunk: unknown, ...rest: unknown[]) => {
        outBytes += byteSizeOf(chunk);
        return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
      }) as Response["write"];

      res.end = ((chunk?: unknown, ...rest: unknown[]) => {
        if (chunk !== undefined && typeof chunk !== "function") {
          outBytes += byteSizeOf(chunk);
        }
        this.recordHttpBandwidth(inBytes, outBytes);
        return (origEnd as (...args: unknown[]) => Response)(chunk, ...rest);
      }) as Response["end"];

      next();
    };
  }

  sample(pushHistory = true): ResourceSnapshot {
    const now = Date.now();
    const elapsedMs = Math.max(100, now - this.lastSampleAt);
    const cpuDelta = process.cpuUsage(this.lastCpu);
    const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
    const cpuPct = Number(Math.min(100, (cpuMs / elapsedMs) * 100).toFixed(1));

    const mem = process.memoryUsage();
    const rssMb = Number((mem.rss / (1024 * 1024)).toFixed(1));
    const heapUsedMb = Number((mem.heapUsed / (1024 * 1024)).toFixed(1));
    const heapTotalMb = Number((mem.heapTotal / (1024 * 1024)).toFixed(1));

    const p50Ns = Number.isFinite(this.elDelay.percentile(50)) ? this.elDelay.percentile(50) : 0;
    const p95Ns = Number.isFinite(this.elDelay.percentile(95)) ? this.elDelay.percentile(95) : 0;
    const eventLoopP50Ms = Number((p50Ns / 1e6).toFixed(2));
    const eventLoopP95Ms = Number((p95Ns / 1e6).toFixed(2));

    const inDelta = Math.max(0, this.totalInBytes - this.lastInBytes);
    const supabaseBytes = this.supabaseOutboundBytes();
    const logicalOutboundBytes = this.totalOutBytes + supabaseBytes;
    const outDelta = Math.max(0, logicalOutboundBytes - this.lastOutBytes);
    const elapsedSec = elapsedMs / 1000;
    const inBytesPerSec = Math.round(inDelta / elapsedSec);
    const outBytesPerSec = Math.round(outDelta / elapsedSec);

    const counts = this.statsProvider?.() ?? { activeRooms: 0, activeSockets: 0 };
    const sample: ResourceSample = {
      at: new Date(now).toISOString(),
      cpuPct,
      rssMb,
      heapUsedMb,
      heapTotalMb,
      eventLoopP50Ms,
      eventLoopP95Ms,
      inBytesPerSec,
      outBytesPerSec,
      activeRooms: counts.activeRooms,
      activeSockets: counts.activeSockets,
    };

    if (pushHistory) {
      this.lastSampleAt = now;
      this.lastCpu = process.cpuUsage();
      this.lastInBytes = this.totalInBytes;
      this.lastOutBytes = logicalOutboundBytes;
      this.elDelay.reset();
      this.history.push(sample);
      if (this.history.length > MAX_HISTORY) this.history.shift();
    }

    const avgOutRate = logicalOutboundBytes / Math.max(1, (now - this.startedAt) / 1000);
    const projectedMonthlyOutboundGb = Number(((avgOutRate * SECONDS_PER_MONTH) / 1e9).toFixed(2));

    const warnings: string[] = [];
    let status: RenderFreeTierStatus["status"] = "ok";
    if (rssMb >= RENDER_RAM_CRIT_MB) {
      status = "critical";
      warnings.push(`RSS memory ${rssMb} MB is near Render Free 512 MB limit.`);
    } else if (rssMb >= RENDER_RAM_WARN_MB) {
      status = "warn";
      warnings.push(`RSS memory ${rssMb} MB exceeds 75% of Render Free 512 MB limit.`);
    }
    if (cpuPct >= 75 || eventLoopP95Ms >= 50) {
      if (status === "ok") status = "warn";
      warnings.push(`High CPU (${cpuPct}%) or event-loop delay (${eventLoopP95Ms} ms).`);
    }
    if (projectedMonthlyOutboundGb >= RENDER_OUTBOUND_MONTHLY_GB * 0.95) {
      status = "critical";
      warnings.push(`Projected outbound traffic (${projectedMonthlyOutboundGb} GB/mo) nears the configured ${RENDER_OUTBOUND_MONTHLY_GB} GB/mo budget (logical estimate).`);
    } else if (projectedMonthlyOutboundGb >= RENDER_OUTBOUND_MONTHLY_GB * 0.75) {
      if (status === "ok") status = "warn";
      warnings.push(`Projected outbound traffic (${projectedMonthlyOutboundGb} GB/mo) exceeds 75% of the configured ${RENDER_OUTBOUND_MONTHLY_GB} GB/mo budget (logical estimate).`);
    }

    const cloudflareOffload: string[] = [];
    if (!this.cdnConfigured) {
      cloudflareOffload.push("Set CDN_BASE_URL to Cloudflare R2/Worker so /player-images/* bypasses Render bandwidth.");
    }
    cloudflareOffload.push("Cache only verified public endpoints (e.g. /api/teams and /api/dashboard); never cache authenticated /api/players or room state at the shared edge.");
    cloudflareOffload.push("Use Cloudflare Turnstile / rate limiting on /api/rooms POST if bot traffic spikes.");

    return {
      uptimeSec: Math.round((now - this.startedAt) / 1000),
      current: sample,
      totals: {
        inBytes: this.totalInBytes,
        outBytes: logicalOutboundBytes,
        supabaseRequestBodyBytes: supabaseBytes,
        voiceProviderRequestBodyBytes: this.voiceProviderRequestBytes,
        measurement: "logical-payload-estimate",
        httpRequests: this.totalHttpRequests,
        wsBroadcastBytes: this.totalWsBroadcastBytes,
      },
      renderFreeTier: {
        tier: "render-free",
        status,
        limits: {
          ramMb: RENDER_RAM_LIMIT_MB,
          ramWarnMb: RENDER_RAM_WARN_MB,
          outboundMonthlyGb: RENDER_OUTBOUND_MONTHLY_GB,
          avgOutboundKbpsCap: Number(((RENDER_OUTBOUND_MONTHLY_GB * 1e9) / SECONDS_PER_MONTH / 1024).toFixed(1)),
        },
        warnings,
        projectedMonthlyOutboundGb,
      },
      cloudflareOffload,
      history: [...this.history],
    };
  }
}

function byteSizeOf(chunk: unknown): number {
  if (typeof chunk === "string") return Buffer.byteLength(chunk);
  if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) return chunk.byteLength;
  return 0;
}
