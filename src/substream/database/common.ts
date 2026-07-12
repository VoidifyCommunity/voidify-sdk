import type {
  ApplyOutcome,
  ChainEventPayload,
  ChainEventRecord,
  EventCursor,
} from "@/substream/types.js";

export interface StoredCursorFields {
  scope_type: string;
  scope_key: string;
  last_index: number | null;
  last_signature: string | null;
  last_sync_at: number;
}

export interface StoredEventFields {
  scope_type: string;
  scope_key: string;
  event_name: string;
  event_index: number;
  signature: string;
  slot: number | null;
  block_time: number | null;
  address: string;
  created_at: number;
}

export type GapOutcome = Extract<ApplyOutcome, { kind: "gap" }>;

export class EventGapError extends Error {
  constructor(public outcome: GapOutcome) {
    super("gap");
  }
}

export function eventIndexToNumber(eventIndex: bigint): number {
  if (eventIndex < 0n || eventIndex > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(
      `Event index ${eventIndex.toString()} is outside the safe integer range`,
    );
  }
  return Number(eventIndex);
}

export function compareEvents(
  a: ChainEventRecord,
  b: ChainEventRecord,
): number {
  return a.eventIndex < b.eventIndex ? -1 : a.eventIndex > b.eventIndex ? 1 : 0;
}

export function sortEvents(
  events: readonly ChainEventRecord[],
): ChainEventRecord[] {
  return [...events].sort(compareEvents);
}

export function guardEvent(
  cursor: EventCursor | null,
  eventIndex: bigint,
): "applied" | "duplicate" | GapOutcome {
  const last = cursor?.lastIndex ?? -1n;
  if (eventIndex <= last) return "duplicate";
  if (eventIndex > last + 1n) {
    return { kind: "gap", expected: last + 1n, got: eventIndex };
  }
  return "applied";
}

export function cursorFromStoredFields(row: StoredCursorFields): EventCursor {
  return {
    scopeType: row.scope_type as EventCursor["scopeType"],
    scopeKey: row.scope_key,
    lastIndex: row.last_index === null ? null : BigInt(row.last_index),
    lastSignature: row.last_signature,
    lastSyncAt: row.last_sync_at,
  };
}

export function eventToStoredFields(
  event: ChainEventRecord,
): StoredEventFields {
  return {
    scope_type: event.scopeType,
    scope_key: event.scopeKey,
    event_name: event.eventName,
    event_index: eventIndexToNumber(event.eventIndex),
    signature: event.signature,
    slot: event.slot,
    block_time: event.blockTime,
    address: event.address,
    created_at: event.createdAt,
  };
}

export function eventFromStoredFields(
  row: StoredEventFields,
  payload: ChainEventPayload,
): ChainEventRecord {
  return {
    scopeType: row.scope_type as ChainEventRecord["scopeType"],
    scopeKey: row.scope_key,
    eventName: row.event_name,
    eventIndex: BigInt(row.event_index),
    signature: row.signature,
    slot: row.slot ?? null,
    blockTime: row.block_time ?? null,
    address: row.address,
    payload,
    createdAt: row.created_at,
  };
}
