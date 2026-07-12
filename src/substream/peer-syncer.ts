import type {
  ChainSyncOptions,
  ProjectionRegistry,
} from "@/substream/chain/index.js";
import { chainEventFromWire } from "@/substream/chain/events.js";
import type { PeerIdentityVerifier } from "@/substream/peer/identity.js";
import type { PeerDiscovery, PeerSelector } from "@/substream/peer/types.js";
import { normalizePeerSubstreamUrl } from "@/substream/peer/utils.js";
import type {
  ChainEventRecord,
  ChainEventWire,
  EventCursor,
  EventScope,
  EventStore,
  SyncProgress,
  SyncStatus,
  SubstreamPeer,
} from "@/substream/types.js";

interface EventsApiResponse {
  events: ChainEventWire[];
  syncStatus?: SyncStatusWire | null;
}

interface SyncStatusWire extends Omit<SyncStatus, "cursor" | "fallback"> {
  cursor: CursorWire | null;
  fallback?: SyncStatus["fallback"] | null;
}

interface CursorWire {
  scopeType: string;
  scopeKey: string;
  lastIndex: string | null;
  lastSignature: string | null;
  lastSyncAt: number;
}

interface PeerSyncerConfig {
  events: EventStore;
  projectionRegistry: ProjectionRegistry;
  discovery: PeerDiscovery;
  peerSelector: PeerSelector;
  identityVerifier?: PeerIdentityVerifier;
  timeout: number;
  syncWaitTimeout: number;
  updateStatus(
    scope: EventScope,
    patch: Partial<SyncStatus>,
  ): Promise<SyncStatus>;
}

type PeerEventSyncMode = "background" | "skip";

interface PeerEventBatch {
  events: ChainEventRecord[];
  syncStatus: SyncStatus | null;
}

export class PeerSyncError extends Error {
  constructor(readonly errors: string[]) {
    super(errors.length > 0 ? errors.join("; ") : "no peer available");
  }
}

export class PeerSyncer {
  constructor(private readonly config: PeerSyncerConfig) {}

  async sync(scope: EventScope, options?: ChainSyncOptions): Promise<string[]> {
    const errors: string[] = [];
    const peers = await this.selectPeers(scope, errors);
    if (peers.length === 0) {
      throw new PeerSyncError(errors);
    }

    for (const peer of peers) {
      try {
        await this.syncFromPeer(scope, peer, options);
        this.config.peerSelector.reportSuccess(peer);
        return errors;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(this.peerError(peer, scope, "sync", message));
        this.config.identityVerifier?.forget(peer);
        await this.config.discovery.remove(peer);
      }
    }

    throw new PeerSyncError(errors);
  }

  private async selectPeers(
    scope: EventScope,
    errors: string[],
  ): Promise<SubstreamPeer[]> {
    let selection;
    try {
      selection = await this.config.peerSelector.rank(
        scope,
        await this.config.discovery.discover(),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`peer discovery failed: ${message}`);
      return [];
    }

    for (const { peer, error } of selection.failed) {
      errors.push(this.peerError(peer, scope, "health", error));
      this.config.identityVerifier?.forget(peer);
      await this.config.discovery.remove(peer);
    }
    return selection.peers;
  }

  private async syncFromPeer(
    scope: EventScope,
    peer: SubstreamPeer,
    options?: ChainSyncOptions,
  ): Promise<void> {
    await this.config.identityVerifier?.verify(peer);
    const status = await this.pullEventsFromPeer(scope, peer, "background");
    if (!status?.running) return;

    await this.waitForPeerSync(peer, scope, status, options);
    await this.pullEventsFromPeer(scope, peer, "skip");
  }

  private async pullEventsFromPeer(
    scope: EventScope,
    peer: SubstreamPeer,
    syncMode?: PeerEventSyncMode,
  ): Promise<SyncStatus | null> {
    const afterIndex = await this.getLastSyncedIndex(scope);
    const batch = await this.fetchPeerEvents(peer, scope, afterIndex, syncMode);
    await this.applyPeerEvents(scope, batch.events, afterIndex);
    return batch.syncStatus;
  }

  private async waitForPeerSync(
    peer: SubstreamPeer,
    scope: EventScope,
    initialStatus: SyncStatus,
    options?: ChainSyncOptions,
  ): Promise<void> {
    let lastProgressKey = progressKey(initialStatus.progress);
    let lastProgressAt = Date.now();
    while (true) {
      const idleFor = Date.now() - lastProgressAt;
      if (idleFor >= this.config.syncWaitTimeout) {
        throw new Error(
          `Peer background sync idle timed out after ${this.config.syncWaitTimeout}ms`,
        );
      }

      await sleep(Math.min(100, this.config.syncWaitTimeout - idleFor));
      const status = await this.fetchPeerSyncStatus(peer, scope);
      const nextProgressKey = progressKey(status.progress);
      if (nextProgressKey !== lastProgressKey) {
        lastProgressKey = nextProgressKey;
        lastProgressAt = Date.now();
      }
      const nextStatus = await this.config.updateStatus(scope, {
        phase: status.phase,
        running: status.running,
        progress: status.progress,
        error: status.error,
        startedAt: status.startedAt,
        completedAt: status.completedAt,
      });
      options?.reporter?.update(nextStatus);
      if (!status.running) {
        if (status.error) throw new Error(status.error);
        return;
      }
    }
  }

  private async fetchPeerEvents(
    peer: SubstreamPeer,
    scope: EventScope,
    afterIndex?: bigint | null,
    syncMode?: PeerEventSyncMode,
  ): Promise<PeerEventBatch> {
    const response = await this.fetchPeerEventsResponse(
      peer,
      scope,
      afterIndex,
      syncMode,
    );
    const data = (await response.json()) as EventsApiResponse;
    return {
      events: data.events.map(chainEventFromWire),
      syncStatus: data.syncStatus ? syncStatusFromWire(data.syncStatus) : null,
    };
  }

  private async fetchPeerEventsResponse(
    peer: SubstreamPeer,
    scope: EventScope,
    afterIndex?: bigint | null,
    syncMode?: PeerEventSyncMode,
  ): Promise<Response> {
    const response = await this.fetchWithTimeout(
      this.peerEventsUrl(peer, scope, afterIndex, syncMode),
      "events",
    );
    if (response.ok) return response;
    if (!syncMode) {
      throw new Error(`events request failed: ${response.statusText}`);
    }

    const retry = await this.fetchWithTimeout(
      this.peerEventsUrl(peer, scope, afterIndex),
      "events",
    );
    if (retry.ok) return retry;

    throw new Error(`events request failed: ${retry.statusText}`);
  }

  private peerEventsUrl(
    peer: SubstreamPeer,
    scope: EventScope,
    afterIndex?: bigint | null,
    syncMode?: PeerEventSyncMode,
  ): string {
    const params = new URLSearchParams();
    if (afterIndex !== null && afterIndex !== undefined) {
      params.set("after_index", afterIndex.toString());
    }
    if (syncMode) {
      params.set("sync", syncMode);
    }
    const query = params.toString();
    return (
      `${normalizePeerSubstreamUrl(peer)}/api/events/${scopePath(scope)}` +
      (query ? `?${query}` : "")
    );
  }

  private async fetchPeerSyncStatus(
    peer: SubstreamPeer,
    scope: EventScope,
  ): Promise<SyncStatus> {
    const url = `${normalizePeerSubstreamUrl(peer)}/api/sync/${scopePath(scope)}/status`;
    const response = await this.fetchWithTimeout(url, "status");

    if (!response.ok) {
      throw new Error(`status request failed: ${response.statusText}`);
    }

    return syncStatusFromWire((await response.json()) as SyncStatusWire);
  }

  private async fetchWithTimeout(
    url: string,
    stage: "events" | "status",
  ): Promise<Response> {
    try {
      return await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(this.config.timeout),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${stage} request failed: ${message}`, { cause: error });
    }
  }

  private async applyPeerEvents(
    scope: EventScope,
    events: ChainEventRecord[],
    afterIndex: bigint | null,
  ): Promise<void> {
    const newEvents = events.filter(
      (event) => afterIndex === null || event.eventIndex > afterIndex,
    );
    if (newEvents.length === 0) return;

    validatePeerEventSequence(scope, newEvents, afterIndex);
    const outcome = await this.config.events.applyBatch(scope, newEvents);
    if (outcome.kind === "gap") {
      throw new Error(
        `Peer events have a gap: expected ${outcome.expected.toString()}, got ${outcome.got.toString()}`,
      );
    }
    await this.config.projectionRegistry.apply(newEvents);
  }

  private async getLastSyncedIndex(scope: EventScope): Promise<bigint | null> {
    return (await this.config.events.getCursor(scope))?.lastIndex ?? null;
  }

  private peerError(
    peer: SubstreamPeer,
    scope: EventScope,
    stage: string,
    message: string,
  ): string {
    return `${peer.substreamUrl} ${scope.scopeType}:${scope.scopeKey} ${stage}: ${message}`;
  }
}

function validatePeerEventSequence(
  scope: EventScope,
  events: ChainEventRecord[],
  afterIndex: bigint | null,
): void {
  let expected = (afterIndex ?? -1n) + 1n;
  for (const event of events) {
    if (
      event.scopeType !== scope.scopeType ||
      event.scopeKey !== scope.scopeKey
    ) {
      throw new Error(
        `Peer event scope mismatch: expected ${scope.scopeType}:${scope.scopeKey}, got ${event.scopeType}:${event.scopeKey}`,
      );
    }
    if (event.eventIndex !== expected) {
      throw new Error(
        `Peer event index mismatch: expected ${expected.toString()}, got ${event.eventIndex.toString()}`,
      );
    }
    expected += 1n;
  }
}

function syncStatusFromWire(status: SyncStatusWire): SyncStatus {
  return {
    ...status,
    cursor: cursorFromWire(status.cursor),
    fallback: status.fallback ?? null,
  };
}

function cursorFromWire(cursor: CursorWire | null): EventCursor | null {
  if (!cursor) return null;
  return {
    scopeType: cursor.scopeType,
    scopeKey: cursor.scopeKey,
    lastIndex: cursor.lastIndex === null ? null : BigInt(cursor.lastIndex),
    lastSignature: cursor.lastSignature,
    lastSyncAt: cursor.lastSyncAt,
  };
}

function scopePath(scope: EventScope): string {
  return `${encodeURIComponent(scope.scopeType)}/${encodeURIComponent(scope.scopeKey)}`;
}

function progressKey(progress: SyncProgress | null): string {
  if (!progress) return "none";
  return `${progress.current}:${progress.total}:${progress.signature}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
