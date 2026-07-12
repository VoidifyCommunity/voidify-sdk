import { Context } from "@/context.js";
import { SubstreamCliClient } from "@/substream/client.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import type {
  CacheStore,
  CacheValue,
  NovaCommitmentRecord,
} from "@/substream/types.js";
import { base64ToBytes, bytesToHex, sha256Bytes } from "@/utils/bytes.js";
import {
  decryptNovaOutputWithIdentity,
  deriveNovaEncryptionIdentity,
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
  type NovaEncryptionIdentity,
  NovaNote,
} from "./note.js";

export interface NovaLatestNote {
  note: NovaNote;
  index: number;
  record: NovaCommitmentRecord;
}

type NovaOwnedNoteResult =
  | { owned: false }
  | { owned: true; note: NovaLatestNote };

export interface NovaNoteScanProgress {
  scanned: number;
  total: number;
}

export interface NovaLatestNoteSyncOptions extends ChainSyncOptions {
  onScanProgress?: (progress: NovaNoteScanProgress) => void;
}

export interface NovaLatestNoteRecordsOptions {
  token?: NovaTokenInput;
  identity?: NovaEncryptionIdentity;
  passphrase?: string;
  cache?: CacheStore;
  onScanProgress?: (progress: NovaNoteScanProgress) => void;
}

type NovaLatestNoteCacheStatus = "found" | "not-found";

interface NovaLatestNoteCacheValue extends CacheValue {
  status: NovaLatestNoteCacheStatus;
  leafIndex: number;
  updatedAt: number;
}

const NOVA_LATEST_NOTE_CACHE_NAMESPACE = "nova.latestNote";

export async function findNovaLatestNote(
  ctx: Context,
  token: NovaTokenInput = "SOL",
  options?: NovaLatestNoteSyncOptions,
  passphrase?: string,
): Promise<NovaLatestNote | null> {
  const { onScanProgress, ...syncOptions } = options ?? {};
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const client = new SubstreamCliClient(ctx);
  await client.init();
  const nova = client.module("nova");
  await nova.sync(tokenConfig.mintAddress, syncOptions);
  const records = await nova.commitments(tokenConfig.mintAddress);
  const identity = await deriveNovaEncryptionIdentity(ctx, passphrase);
  return findNovaLatestNoteInRecords(
    ctx,
    records,
    {
      token: tokenConfig.token,
      identity,
      cache: client.cacheStore,
      onScanProgress,
    },
  );
}

export async function findNovaLatestNoteInRecords(
  ctx: Context,
  records: NovaCommitmentRecord[],
  options: NovaLatestNoteRecordsOptions = {},
): Promise<NovaLatestNote | null> {
  const {
    token = "SOL",
    identity = await deriveNovaEncryptionIdentity(ctx, options.passphrase),
    cache,
    onScanProgress,
  } = options;
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const mintRecords = records.filter(
    (record) => record.mint === tokenConfig.mintAddress,
  );
  if (!cache) {
    return scanNovaLatestNoteRecords(
      mintRecords,
      tokenConfig.mintAddress,
      identity,
      onScanProgress,
    );
  }

  const maxLeafIndex = maxRecordLeafIndex(mintRecords);
  const key = await latestNoteCacheKey(tokenConfig.mintAddress, identity);
  const cached = await readLatestNoteCache(cache, key);

  if (cached?.status === "found") {
    const cachedRecord = mintRecords.find(
      (record) => record.leafIndex === cached.leafIndex,
    );
    if (cachedRecord) {
      const newer = await scanNovaLatestNoteRecords(
        mintRecords.filter((record) => record.leafIndex > cached.leafIndex),
        tokenConfig.mintAddress,
        identity,
        onScanProgress,
      );
      if (newer) {
        await writeLatestNoteCache(cache, key, newer, maxLeafIndex);
        return newer;
      }

      const cachedResult = await inspectNovaNoteRecord(
        cachedRecord,
        tokenConfig.mintAddress,
        identity,
      );
      if (cachedResult.owned) return cachedResult.note;
    }
  }

  const scanAfterLeafIndex =
    cached?.status === "not-found" ? cached.leafIndex : undefined;
  const candidates =
    scanAfterLeafIndex === undefined
      ? mintRecords
      : mintRecords.filter((record) => record.leafIndex > scanAfterLeafIndex);
  const found = await scanNovaLatestNoteRecords(
    candidates,
    tokenConfig.mintAddress,
    identity,
    onScanProgress,
  );
  await writeLatestNoteCache(cache, key, found, maxLeafIndex);
  return found;
}

async function scanNovaLatestNoteRecords(
  records: NovaCommitmentRecord[],
  mintAddress: string,
  identity: NovaEncryptionIdentity,
  onProgress?: (progress: NovaNoteScanProgress) => void,
): Promise<NovaLatestNote | null> {
  const candidates = [...records].sort(
    (a, b) => b.leafIndex - a.leafIndex,
  );
  if (candidates.length > 0) {
    onProgress?.({ scanned: 0, total: candidates.length });
  }

  for (const [index, record] of candidates.entries()) {
    const result = await inspectNovaNoteRecord(
      record,
      mintAddress,
      identity,
    );
    onProgress?.({ scanned: index + 1, total: candidates.length });
    if (!result.owned) continue;
    return result.note;
  }

  return null;
}

async function inspectNovaNoteRecord(
  record: NovaCommitmentRecord,
  mintAddress: string,
  identity: NovaEncryptionIdentity,
): Promise<NovaOwnedNoteResult> {
  let note: NovaNote;
  try {
    note = await decryptNovaOutputWithIdentity(
      identity,
      base64ToBytes(record.encryptedOutput),
    );
  } catch {
    return { owned: false };
  }

  if (note.mintAddress !== mintAddress) return { owned: false };
  if (note.commitment !== record.commitment) return { owned: false };

  return {
    owned: true,
    note: { note, index: record.leafIndex, record },
  };
}

async function latestNoteCacheKey(
  mintAddress: string,
  identity: NovaEncryptionIdentity,
): Promise<string> {
  const identityHash = bytesToHex(await sha256Bytes(identity.encryptionKey));
  return `${mintAddress}:${identityHash}`;
}

async function readLatestNoteCache(
  cache: CacheStore,
  key: string,
): Promise<NovaLatestNoteCacheValue | null> {
  const row = await cache.get(NOVA_LATEST_NOTE_CACHE_NAMESPACE, key);
  if (!row) return null;

  const value = row.value;
  if (
    (value.status !== "found" && value.status !== "not-found") ||
    typeof value.leafIndex !== "number" ||
    !Number.isInteger(value.leafIndex) ||
    typeof value.updatedAt !== "number"
  ) {
    return null;
  }

  return {
    status: value.status,
    leafIndex: value.leafIndex,
    updatedAt: value.updatedAt,
  };
}

async function writeLatestNoteCache(
  cache: CacheStore,
  key: string,
  latest: NovaLatestNote | null,
  maxLeafIndex: number,
): Promise<void> {
  const leafIndex = latest?.record.leafIndex ?? maxLeafIndex;
  await cache.put({
    namespace: NOVA_LATEST_NOTE_CACHE_NAMESPACE,
    key,
    value: {
      status: latest ? "found" : "not-found",
      leafIndex,
      updatedAt: Date.now(),
    } satisfies NovaLatestNoteCacheValue,
    updatedAt: Date.now(),
    expiresAt: null,
  });
}

function maxRecordLeafIndex(records: NovaCommitmentRecord[]): number {
  return records.reduce(
    (max, record) => Math.max(max, record.leafIndex),
    -1,
  );
}
