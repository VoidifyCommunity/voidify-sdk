import type { Express, Request, Response } from "express";
import { Server } from "http";
import Database from "better-sqlite3";
import { Context } from "@/context.js";
import {
  SQLiteCacheStore,
  SQLiteEventStore,
  SQLiteProjectionStore,
  SQLiteScopeStore,
} from "@/substream/database/sqlite.js";
import { EventListener } from "./event-listener.js";
import { chainEventToWire } from "@/substream/chain/events.js";
import type {
  EventCursor,
  EventScope,
  SubstreamPeer,
  SubstreamScopeRecord,
  SyncStatus,
} from "@/substream/types.js";
import {
  createSubstreamRuntime,
  type SubstreamRuntime,
} from "@/substream/runtime.js";
import {
  ChainSubstreamRegistrationDiscovery,
  CacheStorePeerDiscoveryCache,
  createPeerIdentity,
  normalizePeerSubstreamUrl,
  SelfFilteringPeerDiscovery,
  verifyPeerIdentity,
} from "@/substream/peers.js";
import { substreamLogger as logger } from "@/utils/logger.js";
import { createExpressApp, installExpressFallbacks } from "@/server/express.js";

export interface HttpServerConfig {
  port: number;
  host?: string;
}

export interface SubstreamServiceOptions {
  port: number;
  host?: string;
  dbPath: string;
}

type ServiceHealthPhase = "starting" | "syncing" | "healthy" | "failed";

interface ServiceHealth {
  phase: ServiceHealthPhase;
  error: string | null;
  scopes: SubstreamScopeRecord[];
  updatedAt: number;
}

export class HttpServer {
  private app: Express;
  private server: Server | null = null;
  private readonly host: string;
  private readonly port: number;

  constructor(
    private runtime: SubstreamRuntime,
    config: HttpServerConfig,
    private health: () => ServiceHealth,
    private listScopes: () => Promise<SubstreamScopeRecord[]>,
    private discoverScope: (scope: EventScope) => Promise<boolean>,
    private syncScope: (scope: EventScope) => Promise<void>,
    private syncScopeInBackground: (scope: EventScope) => SyncStatus,
    private getScopeSyncStatus: (scope: EventScope) => SyncStatus,
    private createIdentity: (
      audience: string,
      nonce: string,
    ) => Promise<unknown>,
  ) {
    this.port = config.port;
    this.host = config.host || "0.0.0.0";
    this.app = createExpressApp(logger);
    this.setupRoutes();
  }

  private setupRoutes(): void {
    this.app.get("/health", this.handleHealth.bind(this));
    this.app.get("/api/identity", this.handleIdentity.bind(this));
    this.app.get("/api/scopes", this.handleGetScopes.bind(this));
    this.app.get(
      "/api/events/:scopeType/:scopeKey",
      this.handleGetEvents.bind(this),
    );
    this.app.get(
      "/api/sync/:scopeType/:scopeKey/status",
      this.handleGetSyncStatus.bind(this),
    );

    installExpressFallbacks(this.app, logger);
  }

  private async handleHealth(_req: Request, res: Response): Promise<void> {
    const health = this.health();
    if (health.phase === "failed") {
      res.status(503);
    }
    res.json({
      status: health.phase === "healthy" ? "ok" : health.phase,
      error: health.error,
      scopes: health.scopes,
      timestamp: Date.now(),
    });
  }

  private async handleIdentity(req: Request, res: Response): Promise<void> {
    try {
      const audience = this.parseRequiredQueryString(req, res, "audience");
      const nonce = this.parseRequiredQueryString(req, res, "nonce");
      if (audience === null || nonce === null) return;

      res.json(await this.createIdentity(audience, nonce));
    } catch (error) {
      logger.error({ err: error }, "create substream identity failed");
      res.status(500).json({ error: "Failed to create identity" });
    }
  }

  private async handleGetScopes(_req: Request, res: Response): Promise<void> {
    try {
      res.json({ scopes: await this.listScopes() });
    } catch (error) {
      logger.error({ err: error }, "fetch substream scopes failed");
      res.status(500).json({ error: "Failed to fetch scopes" });
    }
  }

  private async handleGetEvents(req: Request, res: Response): Promise<void> {
    try {
      const scope = this.parseScope(req, res);
      if (!scope) return;
      if (!(await this.ensureKnownScope(scope))) {
        res.status(404).json({ error: "Unknown substream scope" });
        return;
      }

      const afterIndex = this.parseAfterIndex(req, res);
      if (afterIndex === false) return;

      const syncMode = req.query.sync;
      const syncStatus =
        syncMode === "skip"
          ? this.getScopeSyncStatus(scope)
          : syncMode === "background"
            ? this.syncScopeInBackground(scope)
            : await this.syncAndGetStatus(scope);

      const events = await this.runtime.events.getAfter(
        scope,
        afterIndex === null ? undefined : afterIndex,
      );
      const cursor = await this.runtime.events.getCursor(scope);

      res.json({
        events: events.map(chainEventToWire),
        total: events.length,
        cursor: cursorToWire(cursor),
        syncStatus: syncStatusToWire(syncStatus),
      });
    } catch (error) {
      logger.error(
        { err: error, params: req.params },
        "fetch chain events failed",
      );
      res.status(500).json({ error: "Failed to fetch events" });
    }
  }

  private async handleGetSyncStatus(
    req: Request,
    res: Response,
  ): Promise<void> {
    try {
      const scope = this.parseScope(req, res);
      if (!scope) return;
      if (!(await this.ensureKnownScope(scope))) {
        res.status(404).json({ error: "Unknown substream scope" });
        return;
      }
      res.json(syncStatusToWire(this.getScopeSyncStatus(scope)));
    } catch (error) {
      logger.error(
        { err: error, params: req.params },
        "fetch sync status failed",
      );
      res.status(500).json({ error: "Failed to fetch sync status" });
    }
  }

  private async syncAndGetStatus(scope: EventScope): Promise<SyncStatus> {
    await this.syncScope(scope);
    return this.getScopeSyncStatus(scope);
  }

  private async ensureKnownScope(scope: EventScope): Promise<boolean> {
    if (await this.isKnownScope(scope)) return true;
    return this.discoverScope(scope);
  }

  private async isKnownScope(scope: EventScope): Promise<boolean> {
    const scopes = await this.listScopes();
    return scopes.some(
      (item) =>
        item.scopeType === scope.scopeType && item.scopeKey === scope.scopeKey,
    );
  }

  private parseScope(req: Request, res: Response): EventScope | null {
    const scopeType = String(req.params.scopeType);
    const scopeKey = String(req.params.scopeKey);
    const scope = this.runtime.registry.parseScope(scopeType, scopeKey);
    if (!scope) {
      res.status(400).json({ error: "Invalid scopeType parameter" });
      return null;
    }
    return scope;
  }

  private parseAfterIndex(req: Request, res: Response): bigint | null | false {
    const raw = req.query.after_index;
    if (raw === undefined) return null;
    if (Array.isArray(raw)) {
      res.status(400).json({ error: "Invalid after_index parameter" });
      return false;
    }
    try {
      return BigInt(String(raw));
    } catch {
      res.status(400).json({ error: "Invalid after_index parameter" });
      return false;
    }
  }

  private parseRequiredQueryString(
    req: Request,
    res: Response,
    name: string,
  ): string | null {
    const raw = req.query[name];
    if (typeof raw === "string" && raw.length > 0) return raw;
    res.status(400).json({ error: `Missing ${name} parameter` });
    return null;
  }

  async start(): Promise<void> {
    await this.runtime.initialize();
    return new Promise((resolve, reject) => {
      try {
        const server = this.app.listen(this.port, this.host);
        this.server = server;

        server.once("listening", () => {
          logger.info({ address: this.getAddress() }, "HTTP server listening");
          resolve();
        });

        server.once("error", (error) => {
          reject(error);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close((error) => {
        if (error) {
          reject(error);
        } else {
          logger.info("HTTP server stopped");
          this.server = null;
          resolve();
        }
      });
    });
  }

  getAddress(): string {
    const address = this.server?.address();
    if (address && typeof address === "object") {
      return `http://${this.host}:${address.port}`;
    }
    return `http://${this.host}:${this.port}`;
  }
}

function cursorToWire(cursor: EventCursor | null) {
  return cursor
    ? {
        scopeType: cursor.scopeType,
        scopeKey: cursor.scopeKey,
        lastIndex:
          cursor.lastIndex === null ? null : cursor.lastIndex.toString(),
        lastSignature: cursor.lastSignature,
        lastSyncAt: cursor.lastSyncAt,
      }
    : null;
}

function syncStatusToWire(status: SyncStatus) {
  return {
    ...status,
    cursor: cursorToWire(status.cursor),
  };
}

function requireSubstreamOwnerPubkey(ctx: Context): string {
  try {
    return ctx.publicKey.toBase58();
  } catch {
    throw new Error("substream server requires a keypair");
  }
}

export class SubstreamService {
  private database: Database.Database;
  private eventListeners: EventListener[];
  private httpServer: HttpServer;
  private runtime: SubstreamRuntime;
  private bootstrapRuntime: SubstreamRuntime;
  private scopeStore: SQLiteScopeStore;
  private health: ServiceHealth = {
    phase: "starting",
    error: null,
    scopes: [],
    updatedAt: Date.now(),
  };
  private isRunning = false;

  constructor(
    private ctx: Context,
    private options: SubstreamServiceOptions,
  ) {
    const ownerPubkey = requireSubstreamOwnerPubkey(ctx);
    this.database = new Database(options.dbPath);

    const stores = {
      events: new SQLiteEventStore(this.database),
      projections: new SQLiteProjectionStore(this.database),
      cache: new SQLiteCacheStore(this.database),
    };
    this.scopeStore = new SQLiteScopeStore(this.database);
    this.runtime = createSubstreamRuntime(ctx, stores, { mode: "local" });
    const peerDiscovery = new SelfFilteringPeerDiscovery(
      new ChainSubstreamRegistrationDiscovery(
        ctx,
        new CacheStorePeerDiscoveryCache(stores.cache),
      ),
      {
        ownerPubkey,
      },
    );
    this.bootstrapRuntime = createSubstreamRuntime(ctx, stores, {
      mode: "peer",
      discovery: peerDiscovery,
    });
    this.eventListeners = [];
    this.httpServer = new HttpServer(
      this.runtime,
      {
        port: options.port,
        host: options.host,
      },
      () => this.health,
      () => this.scopeStore.list(),
      (scope) => this.discoverScope(scope),
      (scope) => this.syncKnownScopeLocally(scope),
      (scope) => this.syncKnownScopeLocallyInBackground(scope),
      (scope) => this.runtime.getSyncStatus(scope, "local"),
      (audience, nonce) => createPeerIdentity(this.ctx, audience, nonce),
    );
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      throw new Error("Service is already running");
    }

    try {
      logger.info({ dbPath: this.options.dbPath }, "initializing database");
      await this.runtime.initialize();
      await this.bootstrapRuntime.initialize();
      await this.scopeStore.initialize();

      logger.info("starting event listeners");
      await this.startEventListeners();

      await this.httpServer.start();

      this.isRunning = true;
      this.startBootstrapSync();
    } catch (error) {
      await this.cleanup();
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    await this.cleanup();
    this.isRunning = false;
    logger.info("service stopped");
  }

  private async startEventListeners(): Promise<void> {
    for (const source of this.runtime.registry.liveEventSources(this.ctx)) {
      const listener = new EventListener(source.program);
      this.eventListeners.push(listener);

      for (const liveEvent of source.events) {
        listener.registerHandler(
          liveEvent.eventName,
          async (event, signature, slot) => {
            const record = await liveEvent.toRecord({
              ctx: this.ctx,
              event,
              signature,
              slot,
            });
            const scope = {
              scopeType: record.scopeType,
              scopeKey: record.scopeKey,
            };
            await this.scopeStore.upsert(scope, "live-event", {
              eventName: record.eventName,
            });
            await this.runtime.applyLiveRecord(scope, record);
            await this.scopeStore.markReady(scope);
          },
        );
      }
    }
  }

  private startBootstrapSync(): void {
    void this.bootstrapSync().catch((error) => {
      this.setHealth({
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
      logger.error({ err: error }, "substream bootstrap sync failed");
    });
  }

  private async bootstrapSync(): Promise<void> {
    let scopes = await this.loadScopes();
    if (scopes.length === 0) {
      logger.info(
        "local substream scope registry is empty; copying scopes from chain-registered peers",
      );
      await this.importScopesFromPeers().catch((error) => {
        logger.warn(
          { err: error },
          "failed to import scopes from peers; waiting for request-time scope discovery",
        );
      });
      scopes = await this.loadScopes();
    }

    if (scopes.length === 0) {
      this.setHealth({
        phase: "healthy",
        error: null,
        scopes: [],
      });
      logger.info("service ready; no substream scopes discovered yet");
      return;
    }

    this.setHealth({
      phase: "syncing",
      error: null,
      scopes,
    });

    for (const scope of scopes) {
      await this.syncKnownScope(scope);
    }

    this.setHealth({
      phase: "healthy",
      error: null,
      scopes: await this.loadScopes(),
    });
    logger.info("service ready");
  }

  private async syncKnownScope(scope: EventScope): Promise<void> {
    try {
      await this.scopeStore.markSyncing(scope);
      await this.refreshHealthScopes();

      await this.bootstrapRuntime.sync(scope);

      await this.scopeStore.markReady(scope);
      await this.refreshHealthScopes();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.scopeStore.markFailed(scope, message);
      await this.refreshHealthScopes();
      throw error;
    }
  }

  private syncKnownScopeInBackground(scope: EventScope): SyncStatus {
    const status = this.bootstrapRuntime.syncInBackground(scope);
    void this.syncKnownScope(scope).catch((error) => {
      logger.error({ err: error, scope }, "background substream sync failed");
    });
    return status;
  }

  private async syncKnownScopeLocally(scope: EventScope): Promise<void> {
    try {
      await this.scopeStore.markSyncing(scope);
      await this.refreshHealthScopes();

      await this.runtime.syncLocal(scope);

      await this.scopeStore.markReady(scope);
      await this.refreshHealthScopes();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.scopeStore.markFailed(scope, message);
      await this.refreshHealthScopes();
      throw error;
    }
  }

  private syncKnownScopeLocallyInBackground(scope: EventScope): SyncStatus {
    const status = this.runtime.syncLocalInBackground(scope);
    void this.syncKnownScopeLocally(scope).catch((error) => {
      logger.error(
        { err: error, scope },
        "background local substream sync failed",
      );
    });
    return status;
  }

  private async discoverScope(scope: EventScope): Promise<boolean> {
    if (!(await this.scopeHasChainRecords(scope))) return false;

    await this.scopeStore.upsert(scope, "manual", {
      source: "request-time-discovery",
    });
    await this.refreshHealthScopes();
    logger.info({ scope }, "discovered substream scope from chain records");
    return true;
  }

  private async scopeHasChainRecords(scope: EventScope): Promise<boolean> {
    try {
      const stream = this.runtime.registry.createStream(this.ctx, scope);
      return (await stream.getChainLastIndex()) >= 0n;
    } catch (error) {
      logger.debug(
        { err: error, scope },
        "substream scope has no chain records",
      );
      return false;
    }
  }

  private async importScopesFromPeers(): Promise<void> {
    const peers = await this.bootstrapRuntime.discoverPeers();
    const errors: string[] = [];
    for (const peer of peers) {
      try {
        const scopes = await this.fetchPeerScopes(peer);
        if (scopes.length === 0) continue;
        for (const scope of scopes) {
          await this.scopeStore.upsert(scope, "peer", {
            peer: peer.substreamUrl,
          });
        }
        return;
      } catch (error) {
        errors.push(
          `${peer.substreamUrl}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    throw new Error(
      `failed to import scopes from peers${
        errors.length > 0 ? `: ${errors.join("; ")}` : ""
      }`,
    );
  }

  private async fetchPeerScopes(peer: SubstreamPeer): Promise<EventScope[]> {
    await verifyPeerIdentity(peer, { timeoutMs: 5000 });
    const response = await fetch(
      `${normalizePeerSubstreamUrl(peer)}/api/scopes`,
      {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch scopes: ${response.statusText}`);
    }

    const data = (await response.json()) as { scopes?: unknown };
    if (!Array.isArray(data.scopes)) {
      throw new Error("Invalid scopes response");
    }

    return data.scopes
      .map((item) => this.parsePeerScope(item))
      .filter((scope) => scope !== null);
  }

  private parsePeerScope(item: unknown): EventScope | null {
    const candidate = item as Partial<EventScope> | null;
    if (
      !candidate ||
      typeof candidate.scopeType !== "string" ||
      typeof candidate.scopeKey !== "string"
    ) {
      return null;
    }
    return this.runtime.registry.parseScope(
      candidate.scopeType,
      candidate.scopeKey,
    );
  }

  private async loadScopes(): Promise<SubstreamScopeRecord[]> {
    return this.scopeStore.list();
  }

  private async refreshHealthScopes(): Promise<void> {
    this.setHealth({ scopes: await this.loadScopes() });
  }

  private setHealth(patch: Partial<ServiceHealth>): void {
    this.health = {
      ...this.health,
      ...patch,
      updatedAt: Date.now(),
    };
  }

  private async cleanup(): Promise<void> {
    try {
      for (const listener of this.eventListeners) {
        listener.removeAllListeners();
      }
      this.eventListeners = [];
      await this.httpServer.stop();
      this.database.close();
    } catch (error) {
      logger.error({ err: error }, "cleanup error");
    }
  }
}
