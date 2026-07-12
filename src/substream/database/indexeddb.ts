import { Dexie, type Table } from "dexie";
import type {
  ApplyOutcome,
  CacheRecord,
  CacheStore,
  CacheValue,
  ChainEventPayload,
  ChainEventRecord,
  EventCursor,
  EventScope,
  EventStore,
  ProjectionStateRecord,
  ProjectionStateValue,
  ProjectionStore,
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

interface EventRow extends StoredEventFields {
  id?: number;
  payload: ChainEventPayload;
}

interface ProjectionStateRow {
  projection_id: string;
  entity_key: string;
  value: ProjectionStateValue;
  updated_at: number;
  last_event_index: number | null;
}

interface CacheRow {
  namespace: string;
  cache_key: string;
  value: CacheValue;
  updated_at: number;
  expires_at: number | null;
}

class VoidifyDexie extends Dexie {
  events!: Table<EventRow, number>;
  projection_states!: Table<ProjectionStateRow, [string, string]>;
  cursors!: Table<StoredCursorFields, [string, string]>;
  cache_entries!: Table<CacheRow, [string, string]>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      events:
        "++id, &[scope_type+scope_key+event_index], event_name, signature, address",
      projection_states: "[projection_id+entity_key], projection_id",
      cursors: "[scope_type+scope_key]",
    });
    this.version(2).stores({
      events:
        "++id, &[scope_type+scope_key+event_index], event_name, signature, address",
      projection_states: "[projection_id+entity_key], projection_id",
      cursors: "[scope_type+scope_key]",
      cache_entries: "[namespace+cache_key], namespace, expires_at",
    });
  }
}

const dbCache = new Map<string, Promise<VoidifyDexie>>();
const applyLocks = new Map<string, Promise<void>>();

async function getDb(dbName: string): Promise<VoidifyDexie> {
  let pending = dbCache.get(dbName);
  if (!pending) {
    pending = (async () => {
      const db = new VoidifyDexie(dbName);
      await db.open();
      return db;
    })();
    dbCache.set(dbName, pending);
  }
  return pending;
}

async function withApplyLock<T>(
  dbName: string,
  scope: EventScope,
  task: () => Promise<T>,
): Promise<T> {
  const key = `${dbName}:${scope.scopeType}:${scope.scopeKey}`;
  const previous = applyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = previous.then(
    () => current,
    () => current,
  );
  applyLocks.set(key, next);

  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (applyLocks.get(key) === next) {
      applyLocks.delete(key);
    }
  }
}

function eventToRow(event: ChainEventRecord): Omit<EventRow, "id"> {
  return {
    ...eventToStoredFields(event),
    payload: event.payload,
  };
}

function rowToEvent(row: EventRow): ChainEventRecord {
  return eventFromStoredFields(row, row.payload);
}

class IndexedDBEventStore implements EventStore {
  private db: VoidifyDexie | null = null;

  constructor(private dbName: string) {}

  async initialize(): Promise<void> {
    this.db = await getDb(this.dbName);
  }

  private getDb(): VoidifyDexie {
    if (!this.db) {
      throw new Error("Database not initialized. Call initialize() first.");
    }
    return this.db;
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

    const db = this.getDb();
    const sorted = sortEvents(events);
    return withApplyLock(this.dbName, scope, async () => {
      try {
        return await db.transaction("rw", [db.events, db.cursors], async () => {
          const cursorRow = await db.cursors.get([
            scope.scopeType,
            scope.scopeKey,
          ]);
          let cursor = cursorRow ? cursorFromStoredFields(cursorRow) : null;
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
            await db.events.add(eventToRow(event));
            const now = Date.now();
            await db.cursors.put({
              scope_type: scope.scopeType,
              scope_key: scope.scopeKey,
              last_index: eventIndexToNumber(event.eventIndex),
              last_signature: event.signature,
              last_sync_at: now,
            });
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
      } catch (error) {
        if (error instanceof EventGapError) return error.outcome;
        throw error;
      }
    });
  }

  async list(
    scope: EventScope,
    opts?: { offset?: number; limit?: number },
  ): Promise<ChainEventRecord[]> {
    const db = this.getDb();
    const rows = await db.events
      .where("[scope_type+scope_key+event_index]")
      .between(
        [scope.scopeType, scope.scopeKey, Dexie.minKey],
        [scope.scopeType, scope.scopeKey, Dexie.maxKey],
      )
      .reverse()
      .toArray();
    const start = opts?.offset ?? 0;
    const end = opts?.limit === undefined ? undefined : start + opts.limit;
    return rows.slice(start, end).map(rowToEvent);
  }

  async getAfter(
    scope: EventScope,
    afterIndex?: bigint,
  ): Promise<ChainEventRecord[]> {
    const db = this.getDb();
    const cutoff =
      afterIndex === undefined ? -Infinity : eventIndexToNumber(afterIndex);
    const rows = await db.events
      .where("[scope_type+scope_key+event_index]")
      .between(
        [scope.scopeType, scope.scopeKey, cutoff],
        [scope.scopeType, scope.scopeKey, Dexie.maxKey],
        false,
        true,
      )
      .toArray();
    return rows.map(rowToEvent);
  }

  async count(scope: EventScope): Promise<number> {
    const db = this.getDb();
    return db.events
      .where("[scope_type+scope_key+event_index]")
      .between(
        [scope.scopeType, scope.scopeKey, Dexie.minKey],
        [scope.scopeType, scope.scopeKey, Dexie.maxKey],
      )
      .count();
  }

  async getCursor(scope: EventScope): Promise<EventCursor | null> {
    const db = this.getDb();
    const row = await db.cursors.get([scope.scopeType, scope.scopeKey]);
    return row ? cursorFromStoredFields(row) : null;
  }
}

class IndexedDBProjectionStore implements ProjectionStore {
  private db: VoidifyDexie | null = null;

  constructor(private dbName: string) {}

  async initialize(): Promise<void> {
    this.db = await getDb(this.dbName);
  }

  private getDb(): VoidifyDexie {
    if (!this.db) {
      throw new Error("Database not initialized. Call initialize() first.");
    }
    return this.db;
  }

  async get(
    projectionId: string,
    key: string,
  ): Promise<ProjectionStateRecord | null> {
    const row = await this.getDb().projection_states.get([projectionId, key]);
    return row ? rowToProjectionState(row) : null;
  }

  async put(record: ProjectionStateRecord): Promise<void> {
    await this.getDb().projection_states.put(projectionStateToRow(record));
  }

  async delete(projectionId: string, key: string): Promise<void> {
    await this.getDb().projection_states.delete([projectionId, key]);
  }

  async list(projectionId: string): Promise<ProjectionStateRecord[]> {
    const rows = await this.getDb()
      .projection_states.where("projection_id")
      .equals(projectionId)
      .toArray();
    return rows.map(rowToProjectionState);
  }

  async clear(projectionId: string): Promise<void> {
    await this.getDb()
      .projection_states.where("projection_id")
      .equals(projectionId)
      .delete();
  }
}

class IndexedDBCacheStore implements CacheStore {
  private db: VoidifyDexie | null = null;

  constructor(private dbName: string) {}

  async initialize(): Promise<void> {
    this.db = await getDb(this.dbName);
  }

  private getDb(): VoidifyDexie {
    if (!this.db) {
      throw new Error("Database not initialized. Call initialize() first.");
    }
    return this.db;
  }

  async get(namespace: string, key: string): Promise<CacheRecord | null> {
    const row = await this.getDb().cache_entries.get([namespace, key]);
    if (!row) return null;

    const record = rowToCacheRecord(row);
    if (record.expiresAt !== null && record.expiresAt <= Date.now()) {
      await this.delete(namespace, key);
      return null;
    }
    return record;
  }

  async put(record: CacheRecord): Promise<void> {
    await this.getDb().cache_entries.put(cacheRecordToRow(record));
  }

  async delete(namespace: string, key: string): Promise<void> {
    await this.getDb().cache_entries.delete([namespace, key]);
  }

  async clear(namespace: string): Promise<void> {
    await this.getDb()
      .cache_entries.where("namespace")
      .equals(namespace)
      .delete();
  }
}

function projectionStateToRow(
  record: ProjectionStateRecord,
): ProjectionStateRow {
  return {
    projection_id: record.projectionId,
    entity_key: record.key,
    value: record.value,
    updated_at: record.updatedAt,
    last_event_index:
      record.lastEventIndex === null
        ? null
        : eventIndexToNumber(record.lastEventIndex),
  };
}

function rowToProjectionState(row: ProjectionStateRow): ProjectionStateRecord {
  return {
    projectionId: row.projection_id,
    key: row.entity_key,
    value: row.value,
    updatedAt: row.updated_at,
    lastEventIndex:
      row.last_event_index === null ? null : BigInt(row.last_event_index),
  };
}

function cacheRecordToRow(record: CacheRecord): CacheRow {
  return {
    namespace: record.namespace,
    cache_key: record.key,
    value: record.value,
    updated_at: record.updatedAt,
    expires_at: record.expiresAt,
  };
}

function rowToCacheRecord(row: CacheRow): CacheRecord {
  return {
    namespace: row.namespace,
    key: row.cache_key,
    value: row.value,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

export function makeIndexedDBStores(
  dbName: string,
  _programId?: string,
): SubstreamStores {
  const events = new IndexedDBEventStore(dbName);
  const projections = new IndexedDBProjectionStore(dbName);
  const cache = new IndexedDBCacheStore(dbName);
  return {
    events,
    projections,
    cache,
  };
}
