import Database from "better-sqlite3";
import type {
  ApplyOutcome,
  CacheRecord,
  CacheStore,
  CacheValue,
  ChainEventRecord,
  EventCursor,
  EventScope,
  EventStore,
  ProjectionStateRecord,
  ProjectionStateValue,
  ProjectionStore,
  SubstreamScopeRecord,
  SubstreamScopeSource,
  SubstreamScopeStatus,
  SubstreamStores,
} from "@/substream/types.js";
import {
  cursorFromStoredFields,
  EventGapError,
  eventFromStoredFields,
  eventIndexToNumber,
  eventToStoredFields,
  guardEvent,
  sortEvents,
  type StoredCursorFields,
  type StoredEventFields,
} from "@/substream/database/common.js";

interface SQLiteEventRow extends StoredEventFields {
  id: number;
  payload_json: string;
}

interface SQLiteProjectionStateRow {
  projection_id: string;
  entity_key: string;
  value_json: string;
  updated_at: number;
  last_event_index: number | null;
}

interface SQLiteCacheRow {
  namespace: string;
  cache_key: string;
  value_json: string;
  updated_at: number;
  expires_at: number | null;
}

interface SQLiteScopeRow {
  scope_type: string;
  scope_key: string;
  source: SubstreamScopeSource;
  status: SubstreamScopeStatus;
  last_discovered_at: number;
  last_sync_started_at: number | null;
  last_sync_completed_at: number | null;
  last_error: string | null;
  metadata_json: string;
}

function ensureCursorsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cursors (
      scope_type TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      last_index INTEGER,
      last_signature TEXT,
      last_sync_at INTEGER NOT NULL,
      PRIMARY KEY (scope_type, scope_key)
    )
  `);
}

function readCursorSync(
  db: Database.Database,
  scope: EventScope,
): EventCursor | null {
  const row = db
    .prepare(
      `SELECT scope_type, scope_key, last_index, last_signature, last_sync_at
       FROM cursors WHERE scope_type = ? AND scope_key = ?`,
    )
    .get(scope.scopeType, scope.scopeKey) as StoredCursorFields | undefined;
  if (!row) return null;
  return cursorFromStoredFields(row);
}

function writeCursorSync(
  db: Database.Database,
  scope: EventScope,
  event: ChainEventRecord,
  lastSyncAt: number,
): void {
  db.prepare(
    `INSERT INTO cursors (scope_type, scope_key, last_index, last_signature, last_sync_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(scope_type, scope_key) DO UPDATE SET
       last_index = excluded.last_index,
       last_signature = excluded.last_signature,
       last_sync_at = excluded.last_sync_at`,
  ).run(
    scope.scopeType,
    scope.scopeKey,
    eventIndexToNumber(event.eventIndex),
    event.signature,
    lastSyncAt,
  );
}

export class SQLiteEventStore implements EventStore {
  constructor(private db: Database.Database) {}

  async initialize(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_type TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        event_name TEXT NOT NULL,
        event_index INTEGER NOT NULL,
        signature TEXT NOT NULL,
        slot INTEGER,
        block_time INTEGER,
        address TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(scope_type, scope_key, event_index)
      );
      CREATE INDEX IF NOT EXISTS idx_events_scope_index
        ON events(scope_type, scope_key, event_index);
      CREATE INDEX IF NOT EXISTS idx_events_name ON events(event_name);
      CREATE INDEX IF NOT EXISTS idx_events_signature ON events(signature);
      CREATE INDEX IF NOT EXISTS idx_events_address ON events(address);
    `);
    ensureCursorsTable(this.db);
  }

  async apply(
    scope: EventScope,
    event: ChainEventRecord,
  ): Promise<ApplyOutcome> {
    return this.applyBatch(scope, [event]);
  }

  async applyBatch(
    scope: EventScope,
    events: ChainEventRecord[],
  ): Promise<ApplyOutcome> {
    if (events.length === 0) {
      const cursor = await this.getCursor(scope);
      return { kind: "applied", cursor: cursor?.lastIndex ?? -1n };
    }

    const sorted = sortEvents(events);
    const tx = this.db.transaction((): ApplyOutcome => {
      let cursor = readCursorSync(this.db, scope);
      let last: ApplyOutcome = {
        kind: "applied",
        cursor: cursor?.lastIndex ?? -1n,
      };

      for (const event of sorted) {
        const guard = guardEvent(cursor, event.eventIndex);
        if (typeof guard !== "string") throw new EventGapError(guard);
        if (guard === "duplicate") {
          last = { kind: "duplicate", cursor: cursor?.lastIndex ?? -1n };
          continue;
        }
        insertEventSync(this.db, event);
        const now = Date.now();
        writeCursorSync(this.db, scope, event, now);
        cursor = {
          scopeType: scope.scopeType,
          scopeKey: scope.scopeKey,
          lastIndex: event.eventIndex,
          lastSignature: event.signature,
          lastSyncAt: now,
        };
        last = { kind: "applied", cursor: event.eventIndex };
      }
      return last;
    });

    try {
      return tx();
    } catch (error) {
      if (error instanceof EventGapError) return error.outcome;
      throw new Error("Failed to apply chain events", { cause: error });
    }
  }

  async list(
    scope: EventScope,
    opts?: { offset?: number; limit?: number },
  ): Promise<ChainEventRecord[]> {
    let query = `
      SELECT * FROM events
      WHERE scope_type = ? AND scope_key = ?
      ORDER BY event_index DESC
    `;
    const params: unknown[] = [scope.scopeType, scope.scopeKey];
    const { offset, limit } = opts ?? {};
    if (limit !== undefined) {
      query += " LIMIT ?";
      params.push(limit);
      if (offset !== undefined && offset > 0) {
        query += " OFFSET ?";
        params.push(offset);
      }
    } else if (offset !== undefined && offset > 0) {
      query += " LIMIT -1 OFFSET ?";
      params.push(offset);
    }
    const rows = this.db.prepare(query).all(...params) as SQLiteEventRow[];
    return rows.map(rowToEvent);
  }

  async getAfter(
    scope: EventScope,
    afterIndex?: bigint,
  ): Promise<ChainEventRecord[]> {
    let query = `
      SELECT * FROM events
      WHERE scope_type = ? AND scope_key = ?
    `;
    const params: unknown[] = [scope.scopeType, scope.scopeKey];
    if (afterIndex !== undefined) {
      query += " AND event_index > ?";
      params.push(eventIndexToNumber(afterIndex));
    }
    query += " ORDER BY event_index ASC";
    const rows = this.db.prepare(query).all(...params) as SQLiteEventRow[];
    return rows.map(rowToEvent);
  }

  async count(scope: EventScope): Promise<number> {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as count FROM events
         WHERE scope_type = ? AND scope_key = ?`,
      )
      .get(scope.scopeType, scope.scopeKey) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  async getCursor(scope: EventScope): Promise<EventCursor | null> {
    return readCursorSync(this.db, scope);
  }
}

function insertEventSync(db: Database.Database, event: ChainEventRecord): void {
  const row = eventToStoredFields(event);
  db.prepare(
    `INSERT INTO events
     (scope_type, scope_key, event_name, event_index,
      signature, slot, block_time, address, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.scope_type,
    row.scope_key,
    row.event_name,
    row.event_index,
    row.signature,
    row.slot,
    row.block_time,
    row.address,
    JSON.stringify(event.payload),
    row.created_at,
  );
}

function rowToEvent(row: SQLiteEventRow): ChainEventRecord {
  return eventFromStoredFields(
    row,
    JSON.parse(row.payload_json) as ChainEventRecord["payload"],
  );
}

export class SQLiteProjectionStore implements ProjectionStore {
  constructor(private db: Database.Database) {}

  async initialize(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projection_states (
        projection_id TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        last_event_index INTEGER,
        PRIMARY KEY (projection_id, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_projection_states_projection
        ON projection_states(projection_id);
    `);
  }

  async get(
    projectionId: string,
    key: string,
  ): Promise<ProjectionStateRecord | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM projection_states
         WHERE projection_id = ? AND entity_key = ?`,
      )
      .get(projectionId, key) as SQLiteProjectionStateRow | undefined;
    return row ? rowToProjectionState(row) : null;
  }

  async put(record: ProjectionStateRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO projection_states
         (projection_id, entity_key, value_json, updated_at, last_event_index)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(projection_id, entity_key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at,
          last_event_index = excluded.last_event_index`,
      )
      .run(
        record.projectionId,
        record.key,
        JSON.stringify(record.value),
        record.updatedAt,
        record.lastEventIndex === null
          ? null
          : eventIndexToNumber(record.lastEventIndex),
      );
  }

  async delete(projectionId: string, key: string): Promise<void> {
    this.db
      .prepare(
        `DELETE FROM projection_states
         WHERE projection_id = ? AND entity_key = ?`,
      )
      .run(projectionId, key);
  }

  async list(projectionId: string): Promise<ProjectionStateRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM projection_states
         WHERE projection_id = ?
         ORDER BY entity_key ASC`,
      )
      .all(projectionId) as SQLiteProjectionStateRow[];
    return rows.map(rowToProjectionState);
  }

  async clear(projectionId: string): Promise<void> {
    this.db
      .prepare("DELETE FROM projection_states WHERE projection_id = ?")
      .run(projectionId);
  }
}

export class SQLiteCacheStore implements CacheStore {
  constructor(private db: Database.Database) {}

  async initialize(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cache_entries (
        namespace TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER,
        PRIMARY KEY (namespace, cache_key)
      );
      CREATE INDEX IF NOT EXISTS idx_cache_entries_expires
        ON cache_entries(expires_at);
    `);
  }

  async get(namespace: string, key: string): Promise<CacheRecord | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM cache_entries
         WHERE namespace = ? AND cache_key = ?`,
      )
      .get(namespace, key) as SQLiteCacheRow | undefined;
    if (!row) return null;

    const record = rowToCacheRecord(row);
    if (record.expiresAt !== null && record.expiresAt <= Date.now()) {
      await this.delete(namespace, key);
      return null;
    }
    return record;
  }

  async put(record: CacheRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO cache_entries
         (namespace, cache_key, value_json, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(namespace, cache_key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        record.namespace,
        record.key,
        JSON.stringify(record.value),
        record.updatedAt,
        record.expiresAt,
      );
  }

  async delete(namespace: string, key: string): Promise<void> {
    this.db
      .prepare(
        `DELETE FROM cache_entries
         WHERE namespace = ? AND cache_key = ?`,
      )
      .run(namespace, key);
  }

  async clear(namespace: string): Promise<void> {
    this.db
      .prepare("DELETE FROM cache_entries WHERE namespace = ?")
      .run(namespace);
  }
}

export class SQLiteScopeStore {
  constructor(private db: Database.Database) {}

  async initialize(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS substream_scopes (
        scope_type TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL,
        last_discovered_at INTEGER NOT NULL,
        last_sync_started_at INTEGER,
        last_sync_completed_at INTEGER,
        last_error TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (scope_type, scope_key)
      );
      CREATE INDEX IF NOT EXISTS idx_substream_scopes_status
        ON substream_scopes(status);
    `);
  }

  async list(): Promise<SubstreamScopeRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM substream_scopes
         ORDER BY scope_type ASC, scope_key ASC`,
      )
      .all() as SQLiteScopeRow[];
    return rows.map(rowToScope);
  }

  async upsert(
    scope: EventScope,
    source: SubstreamScopeSource,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO substream_scopes
         (scope_type, scope_key, source, status, last_discovered_at,
          last_sync_started_at, last_sync_completed_at, last_error, metadata_json)
         VALUES (?, ?, ?, 'pending', ?, NULL, NULL, NULL, ?)
         ON CONFLICT(scope_type, scope_key) DO UPDATE SET
          source = excluded.source,
          last_discovered_at = excluded.last_discovered_at,
          metadata_json = excluded.metadata_json`,
      )
      .run(
        scope.scopeType,
        scope.scopeKey,
        source,
        now,
        JSON.stringify(metadata),
      );
  }

  async markSyncing(scope: EventScope): Promise<void> {
    this.updateSyncState(scope, "syncing", {
      lastSyncStartedAt: Date.now(),
      lastError: null,
    });
  }

  async markReady(scope: EventScope): Promise<void> {
    this.updateSyncState(scope, "ready", {
      lastSyncCompletedAt: Date.now(),
      lastError: null,
    });
  }

  async markFailed(scope: EventScope, error: string): Promise<void> {
    this.updateSyncState(scope, "failed", {
      lastSyncCompletedAt: Date.now(),
      lastError: error,
    });
  }

  private updateSyncState(
    scope: EventScope,
    status: SubstreamScopeStatus,
    patch: {
      lastSyncStartedAt?: number;
      lastSyncCompletedAt?: number;
      lastError?: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE substream_scopes SET
          status = ?,
          last_sync_started_at = COALESCE(?, last_sync_started_at),
          last_sync_completed_at = COALESCE(?, last_sync_completed_at),
          last_error = ?
         WHERE scope_type = ? AND scope_key = ?`,
      )
      .run(
        status,
        patch.lastSyncStartedAt ?? null,
        patch.lastSyncCompletedAt ?? null,
        patch.lastError ?? null,
        scope.scopeType,
        scope.scopeKey,
      );
  }
}

function rowToProjectionState(
  row: SQLiteProjectionStateRow,
): ProjectionStateRecord {
  return {
    projectionId: row.projection_id,
    key: row.entity_key,
    value: JSON.parse(row.value_json) as ProjectionStateValue,
    updatedAt: row.updated_at,
    lastEventIndex:
      row.last_event_index === null ? null : BigInt(row.last_event_index),
  };
}

function rowToCacheRecord(row: SQLiteCacheRow): CacheRecord {
  return {
    namespace: row.namespace,
    key: row.cache_key,
    value: JSON.parse(row.value_json) as CacheValue,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at ?? null,
  };
}

function rowToScope(row: SQLiteScopeRow): SubstreamScopeRecord {
  return {
    scopeType: row.scope_type,
    scopeKey: row.scope_key,
    source: row.source,
    status: row.status,
    lastDiscoveredAt: row.last_discovered_at,
    lastSyncStartedAt: row.last_sync_started_at ?? null,
    lastSyncCompletedAt: row.last_sync_completed_at ?? null,
    lastError: row.last_error ?? null,
    metadata: JSON.parse(row.metadata_json),
  };
}

export function makeSQLiteStores(
  path: string,
  _programId?: string,
): SubstreamStores {
  const db = new Database(path && path.length > 0 ? path : ":memory:");
  const events = new SQLiteEventStore(db);
  const projections = new SQLiteProjectionStore(db);
  const cache = new SQLiteCacheStore(db);
  return {
    events,
    projections,
    cache,
  };
}
