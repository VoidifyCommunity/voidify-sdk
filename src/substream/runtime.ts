import type { Context, SubstreamConfig, SubstreamMode } from "@/context.js";
import type {
  CacheStore,
  EventScope,
  EventStore,
  ProjectionStore,
  SyncProgress,
  SyncStatus,
  SubstreamPeer,
  SubstreamStores,
} from "@/substream/types.js";
import {
  type ChainSyncOptions,
  ChainEventSyncer,
  ProjectionRegistry,
} from "@/substream/chain/index.js";
import {
  SubstreamModuleRegistry,
  type SubstreamModule,
  type SubstreamModuleRuntime,
} from "@/substream/chain/registry.js";
import { createSubstreamRegistry } from "@/substream/modules/index.js";
import {
  ChainSubstreamRegistrationDiscovery,
  HealthAwarePeerSelector,
  PeerIdentityVerifier,
  CacheStorePeerDiscoveryCache,
  positiveIntegerOrDefault,
  type PeerDiscovery,
  type PeerSelector,
} from "@/substream/peers.js";
import { PeerSyncError, PeerSyncer } from "@/substream/peer-syncer.js";
import { substreamLogger as logger } from "@/utils/logger.js";

export interface SubstreamRuntimeConfig {
  mode?: SubstreamMode;
  timeout?: number;
  peerTimeoutMs?: number;
  peerSyncWaitTimeoutMs?: number;
  maxPeers?: number;
  discovery?: PeerDiscovery;
  peerSelector?: PeerSelector;
  peerIdentityVerifier?: PeerIdentityVerifier;
}

type SyncMode = "local" | "peer";

interface SyncRun {
  updateProgress(progress: SyncProgress): void;
}

export class SubstreamRuntime implements SubstreamModuleRuntime {
  readonly ctx: Context;
  readonly events: EventStore;
  readonly projections: ProjectionStore;
  readonly cache: CacheStore;
  readonly registry: SubstreamModuleRegistry;
  readonly projectionRegistry: ProjectionRegistry;
  readonly syncer: ChainEventSyncer;

  private readonly mode: SubstreamMode;
  private readonly timeout: number;
  private readonly peerSyncWaitTimeout: number;
  private readonly maxPeers: number;
  private readonly discovery: PeerDiscovery;
  private readonly peerSelector: PeerSelector;
  private readonly peerIdentityVerifier: PeerIdentityVerifier;
  private readonly peerSyncer: PeerSyncer;
  private readonly syncInFlight = new Map<string, Promise<void>>();
  private readonly syncStatuses = new Map<string, SyncStatus>();
  private initialized = false;

  constructor(
    ctx: Context,
    stores: SubstreamStores,
    config?: SubstreamRuntimeConfig,
    modules?: readonly SubstreamModule[],
  ) {
    const substreamConfig = getOptionalSubstreamConfig(ctx);
    this.ctx = ctx;
    this.events = stores.events;
    this.projections = stores.projections;
    this.cache = stores.cache;
    this.mode = config?.mode ?? substreamConfig?.type ?? "peer";
    this.timeout = positiveIntegerOrDefault(
      config?.peerTimeoutMs ??
        config?.timeout ??
        substreamConfig?.peerTimeoutMs ??
        5000,
      5000,
    );
    this.peerSyncWaitTimeout = positiveIntegerOrDefault(
      config?.peerSyncWaitTimeoutMs ??
        substreamConfig?.peerSyncWaitTimeoutMs ??
        10_000,
      10_000,
    );
    this.maxPeers = positiveIntegerOrDefault(
      config?.maxPeers ?? substreamConfig?.maxPeers ?? 5,
      5,
    );
    this.discovery =
      config?.discovery ??
      new ChainSubstreamRegistrationDiscovery(
        ctx,
        new CacheStorePeerDiscoveryCache(this.cache),
      );
    this.peerIdentityVerifier =
      config?.peerIdentityVerifier ??
      new PeerIdentityVerifier({ timeoutMs: this.timeout });
    this.peerSelector =
      config?.peerSelector ??
      new HealthAwarePeerSelector(
        this.timeout,
        this.maxPeers,
        this.peerIdentityVerifier,
      );
    this.registry = modules
      ? new SubstreamModuleRegistry([...modules])
      : createSubstreamRegistry();
    this.projectionRegistry = new ProjectionRegistry();
    for (const projection of this.registry.createProjections(
      this.projections,
    )) {
      this.projectionRegistry.register(projection);
    }
    this.syncer = new ChainEventSyncer(this.events, this.projectionRegistry);
    this.peerSyncer = new PeerSyncer({
      events: this.events,
      projectionRegistry: this.projectionRegistry,
      discovery: this.discovery,
      peerSelector: this.peerSelector,
      identityVerifier: this.peerIdentityVerifier,
      timeout: this.timeout,
      syncWaitTimeout: this.peerSyncWaitTimeout,
      updateStatus: (scope, patch) =>
        Promise.resolve(this.setSyncStatus(scope, "peer", patch)),
    });
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.events.initialize();
    await this.projections.initialize();
    await this.cache.initialize();
    this.initialized = true;
  }

  module(id: string): unknown {
    const module = this.registry.getById(id);
    if (!module?.createClientApi) {
      throw new Error(`Unknown substream module: ${id}`);
    }
    return module.createClientApi(this);
  }

  async sync(scope: EventScope, options?: ChainSyncOptions): Promise<void> {
    if (this.mode === "local") {
      await this.syncLocal(scope, options);
      return;
    }

    try {
      await this.syncPeerFirst(scope, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to sync substream scope ${scope.scopeType}:${scope.scopeKey}: ${message}`,
        {
          cause: error,
        },
      );
    }
  }

  async discoverPeers(): Promise<SubstreamPeer[]> {
    return this.discovery.discover();
  }

  async syncLocal(
    scope: EventScope,
    options?: ChainSyncOptions,
  ): Promise<void> {
    await this.runScopedSync(scope, "local", options, (run) =>
      this.syncLocalEvents(scope, run),
    );
  }

  syncLocalInBackground(scope: EventScope): SyncStatus {
    return this.startSyncInBackground(scope, "local");
  }

  syncInBackground(scope: EventScope): SyncStatus {
    const mode = this.mode === "local" ? "local" : "peer";
    return this.startSyncInBackground(scope, mode);
  }

  private startSyncInBackground(scope: EventScope, mode: SyncMode): SyncStatus {
    const key = this.syncKey(scope, mode);
    if (!this.syncInFlight.has(key)) {
      const sync =
        mode === "local" ? this.syncLocal(scope) : this.syncPeerFirst(scope);
      void sync.catch(() => undefined);
    }
    return this.getSyncStatus(scope, mode);
  }

  async applyLiveEvent(eventScope: EventScope): Promise<void> {
    await this.syncLocal(eventScope);
  }

  async applyLiveRecord(
    scope: EventScope,
    record: Parameters<ChainEventSyncer["applyLiveEvent"]>[1],
  ): Promise<void> {
    await this.syncer.applyLiveEvent(
      this.registry.createStream(this.ctx, scope),
      record,
    );
  }

  async rebuildProjection(
    scope: EventScope,
    projectionId: string,
  ): Promise<void> {
    const projection = this.projectionRegistry.get(projectionId);
    if (!projection) {
      throw new Error(`Unknown substream projection: ${projectionId}`);
    }
    await this.projections.clear(projectionId);
    const events = await this.events.getAfter(scope);
    await projection.apply(events.filter((event) => projection.matches(event)));
  }

  getSyncStatus(
    scope: EventScope,
    mode: "local" | "peer" = "local",
  ): SyncStatus {
    const status = this.ensureSyncStatus(scope, mode);
    if (status.running && !this.syncInFlight.has(this.syncKey(scope, mode))) {
      return this.setSyncStatus(scope, mode, {
        phase: status.error ? "failed" : "complete",
        running: false,
        completedAt: status.completedAt ?? Date.now(),
      });
    }
    return status;
  }

  private async syncPeerFirst(
    scope: EventScope,
    options?: ChainSyncOptions,
  ): Promise<void> {
    await this.runScopedSync(scope, "peer", options, (run) =>
      this.syncPeerThenLocalFallback(scope, options, run),
    );
  }

  private async syncPeerThenLocalFallback(
    scope: EventScope,
    options: ChainSyncOptions | undefined,
    run: SyncRun,
  ): Promise<void> {
    try {
      await this.peerSyncer.sync(scope, options);
      return;
    } catch (error) {
      if (!(error instanceof PeerSyncError)) throw error;

      const errors = error.errors;
      this.setSyncStatus(scope, "peer", {
        fallback: {
          mode: "local",
          reason: errors.length > 0 ? "peer-sync-failed" : "no-peer-available",
          errors: [...errors],
        },
      });
      await this.syncLocalEvents(scope, run);
      this.logPeerFallback(scope, errors);
    }
  }

  private logPeerFallback(scope: EventScope, errors: string[]): void {
    if (errors.length === 0) return;
    logger.warn(
      { scope, errors },
      "substream peer sync failed; fell back to chain sync",
    );
  }

  private async syncLocalEvents(
    scope: EventScope,
    run: SyncRun,
  ): Promise<void> {
    await this.syncer.checkAndSync(
      this.registry.createStream(this.ctx, scope),
      run,
    );
  }

  private async runScopedSync(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
    task: (run: SyncRun) => Promise<unknown>,
  ): Promise<void> {
    const key = this.syncKey(scope, mode);
    const running = this.syncInFlight.get(key);
    if (running) {
      this.reportSyncStatus(scope, mode, options);
      await running;
      this.reportSyncStatus(scope, mode, options);
      return;
    }

    this.markSyncStarting(scope, mode);
    const pending = this.performScopedSync(scope, mode, options, task);
    this.syncInFlight.set(key, pending);

    try {
      this.reportSyncStatus(scope, mode, options);
      await pending;
      this.reportSyncStatus(scope, mode, options);
    } catch (error) {
      await this.markSyncFailed(scope, mode, error);
      this.reportSyncStatus(scope, mode, options);
      throw error;
    } finally {
      if (this.syncInFlight.get(key) === pending) {
        this.syncInFlight.delete(key);
      }
    }
  }

  private async performScopedSync(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
    task: (run: SyncRun) => Promise<unknown>,
  ): Promise<void> {
    await this.markSyncChecking(scope, mode, options);
    await task(this.createSyncRun(scope, mode, options));
    await this.markSyncComplete(scope, mode, options);
  }

  private createSyncRun(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
  ): SyncRun {
    return {
      updateProgress: (progress) => {
        const status = this.setSyncStatus(scope, mode, {
          phase: "syncing",
          running: true,
          progress,
        });
        options?.reporter?.update(status);
      },
    };
  }

  private markSyncStarting(scope: EventScope, mode: SyncMode): SyncStatus {
    return this.setSyncStatus(scope, mode, {
      phase: "checking",
      running: true,
      progress: null,
      error: null,
      fallback: null,
      startedAt: Date.now(),
      completedAt: null,
    });
  }

  private async markSyncChecking(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
  ): Promise<void> {
    const status = this.setSyncStatus(scope, mode, {
      phase: "checking",
      running: true,
      progress: null,
      cursor: await this.events.getCursor(scope),
      error: null,
      fallback: null,
      startedAt: Date.now(),
      completedAt: null,
    });
    options?.reporter?.update(status);
  }

  private async markSyncComplete(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
  ): Promise<void> {
    const status = this.setSyncStatus(scope, mode, {
      phase: "complete",
      running: false,
      cursor: await this.events.getCursor(scope),
      completedAt: Date.now(),
    });
    options?.reporter?.update(status);
  }

  private async markSyncFailed(
    scope: EventScope,
    mode: SyncMode,
    error: unknown,
  ): Promise<void> {
    this.setSyncStatus(scope, mode, {
      phase: "failed",
      running: false,
      error: error instanceof Error ? error.message : String(error),
      cursor: await this.events.getCursor(scope),
      completedAt: Date.now(),
    });
  }

  private reportSyncStatus(
    scope: EventScope,
    mode: SyncMode,
    options: ChainSyncOptions | undefined,
  ): void {
    options?.reporter?.update(this.ensureSyncStatus(scope, mode));
  }

  private syncKey(scope: EventScope, mode: SyncMode): string {
    return `${mode}:${scope.scopeType}:${scope.scopeKey}`;
  }

  private ensureSyncStatus(scope: EventScope, mode: SyncMode): SyncStatus {
    const key = this.syncKey(scope, mode);
    const status = this.syncStatuses.get(key);
    if (status) return status;
    const initial: SyncStatus = {
      ...scope,
      mode,
      phase: "idle",
      running: false,
      progress: null,
      cursor: null,
      error: null,
      fallback: null,
      startedAt: null,
      updatedAt: Date.now(),
      completedAt: null,
    };
    this.syncStatuses.set(key, initial);
    return initial;
  }

  private setSyncStatus(
    scope: EventScope,
    mode: SyncMode,
    patch: Partial<SyncStatus>,
  ): SyncStatus {
    const current = this.ensureSyncStatus(scope, mode);
    const next = {
      ...current,
      ...patch,
      updatedAt: Date.now(),
    };
    this.syncStatuses.set(this.syncKey(scope, mode), next);
    return next;
  }
}

function getOptionalSubstreamConfig(ctx: Context): SubstreamConfig | undefined {
  try {
    return ctx.substream;
  } catch {
    return undefined;
  }
}

export function createSubstreamRuntime(
  ctx: Context,
  stores: SubstreamStores,
  config?: SubstreamRuntimeConfig,
  modules?: readonly SubstreamModule[],
): SubstreamRuntime {
  return new SubstreamRuntime(ctx, stores, config, modules);
}
