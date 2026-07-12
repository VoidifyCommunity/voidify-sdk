import type {
  PeerHealth,
  EventScope,
  SubstreamPeer,
} from "@/substream/types.js";
import type { PeerSelection, PeerSelector } from "@/substream/peer/types.js";
import { PeerIdentityVerifier } from "@/substream/peer/identity.js";
import {
  normalizePeerSubstreamUrl,
  peerKey,
  positiveIntegerOrDefault,
} from "@/substream/peer/utils.js";

export class HealthAwarePeerSelector implements PeerSelector {
  private readonly successes = new Map<string, number>();
  private readonly healthChecker: PeerHealthChecker;
  private readonly maxPeers: number;

  constructor(
    timeoutMs: number,
    maxPeers: number,
    identityVerifier?: PeerIdentityVerifier,
  ) {
    this.maxPeers = positiveIntegerOrDefault(maxPeers, 1);
    this.healthChecker = new PeerHealthChecker(
      timeoutMs,
      identityVerifier ?? new PeerIdentityVerifier({ timeoutMs }),
    );
  }

  async rank(
    _scope: EventScope,
    peers: SubstreamPeer[],
  ): Promise<PeerSelection> {
    const candidateLimit = Math.max(this.maxPeers * 3, this.maxPeers);
    const candidates = [...peers]
      .sort(
        (a, b) =>
          (this.successes.get(peerKey(b)) ?? 0) -
          (this.successes.get(peerKey(a)) ?? 0),
      )
      .slice(0, candidateLimit);
    const health = await Promise.all(
      candidates.map((peer) => this.healthChecker.check(peer)),
    );

    return {
      peers: health
        .filter((item) => item.ok)
        .sort((a, b) => this.compareHealth(a, b))
        .slice(0, this.maxPeers)
        .map((item) => item.peer),
      failed: health
        .filter((item) => !item.ok)
        .map((item) => ({
          peer: item.peer,
          error: item.error ?? "health check failed",
        })),
    };
  }

  reportSuccess(peer: SubstreamPeer): void {
    this.successes.set(peerKey(peer), Date.now());
  }

  private compareHealth(a: PeerHealth, b: PeerHealth): number {
    const aSuccess = this.successes.get(peerKey(a.peer)) ?? 0;
    const bSuccess = this.successes.get(peerKey(b.peer)) ?? 0;
    if (aSuccess !== bSuccess) return bSuccess - aSuccess;

    const aLatency = a.latencyMs ?? Number.MAX_SAFE_INTEGER;
    const bLatency = b.latencyMs ?? Number.MAX_SAFE_INTEGER;
    if (aLatency !== bLatency) return aLatency - bLatency;

    return 0;
  }
}

class PeerHealthChecker {
  private readonly timeoutMs: number;

  constructor(
    timeoutMs: number,
    private readonly identityVerifier?: PeerIdentityVerifier,
  ) {
    this.timeoutMs = positiveIntegerOrDefault(timeoutMs, 5000);
  }

  async check(peer: SubstreamPeer): Promise<PeerHealth> {
    const startedAt = Date.now();
    try {
      await this.identityVerifier?.verify(peer);
      const response = await fetch(
        `${normalizePeerSubstreamUrl(peer)}/health`,
        {
          method: "GET",
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
      return {
        peer,
        ok: response.ok,
        latencyMs: Date.now() - startedAt,
        error: response.ok ? undefined : response.statusText,
      };
    } catch (error) {
      return {
        peer,
        ok: false,
        latencyMs: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
