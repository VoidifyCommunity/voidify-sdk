import type { ChainEventRecord } from "@/substream/types.js";

export interface PageOptions {
  offset?: number;
  limit?: number;
}

export function pageRecords<T>(records: T[], opts?: PageOptions): T[] {
  const offset = opts?.offset && opts.offset > 0 ? opts.offset : 0;
  const end = opts?.limit === undefined ? undefined : offset + opts.limit;
  return records.slice(offset, end);
}

export function sortByEventIndex(
  events: readonly ChainEventRecord[],
): ChainEventRecord[] {
  return [...events].sort((a, b) =>
    a.eventIndex < b.eventIndex ? -1 : a.eventIndex > b.eventIndex ? 1 : 0,
  );
}

export function payloadBigInt(event: ChainEventRecord, key: string): bigint {
  const value = event.payload[key];
  if (value === null || value === undefined) return 0n;
  return BigInt(String(value));
}
