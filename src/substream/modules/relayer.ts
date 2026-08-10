import { PublicKey } from "@solana/web3.js";
import type { Context } from "@/context.js";
import type {
  ChainEventRecord,
  EventProjection,
  EventScope,
  NovaWithdrawalRecord,
  ProjectionStateValue,
  ProjectionStore,
  RelayerRecord,
  WithdrawalRecord,
} from "@/substream/types.js";
import type { SubstreamModule } from "@/substream/chain/registry.js";
import type {
  ChainSyncRun,
  ChainSyncOptions,
  EventStreamSpec,
} from "@/substream/chain/index.js";
import { normalizePayload } from "@/substream/chain/events.js";
import type {
  VoidifyEventName,
  VoidifyRuntimeEventMap,
} from "@/types/events.js";
import {
  parseEventsFromLogs,
  type DecodedEvent,
} from "@/utils/anchor-events.js";
import { substreamLogger } from "@/utils/logger.js";
import {
  syncTransactionBatches,
  type TransactionEvent,
} from "@/substream/chain/utils.js";
import {
  pageRecords,
  payloadBigInt,
  sortByEventIndex,
} from "@/substream/modules/common.js";
import { VoidifyProgram } from "@/voidify/program.js";
import { NATIVE_SOL_MINT_ADDRESS } from "@/voidify/nova/note.js";

export interface RelayerModuleApi {
  sync(options?: ChainSyncOptions): Promise<void>;
  list(): Promise<RelayerRecord[]>;
  get(pubkey: string): Promise<RelayerRecord | null>;
  withdrawals(opts?: {
    denomination?: bigint;
    offset?: number;
    limit?: number;
  }): Promise<WithdrawalRecord[]>;
  novaWithdrawals(opts?: {
    mintAddress?: string;
    offset?: number;
    limit?: number;
  }): Promise<NovaWithdrawalRecord[]>;
  rebuild(): Promise<void>;
}

type IndexedRelayerEventName =
  | Extract<VoidifyEventName, `relayer${string}Event`>
  | "withdrawalEvent"
  | "novaWithdrawalEvent";

type DecodedRelayerEvent = DecodedEvent<
  VoidifyRuntimeEventMap,
  IndexedRelayerEventName
>;

interface RelayerConfigSnapshot {
  name?: unknown;
  url?: unknown;
  feeBps?: unknown;
}

interface RelayerStateRecord extends RelayerRecord {
  lastEventIndex: bigint;
}

export const RELAYER_SCOPE: EventScope = {
  scopeType: "relayer",
  scopeKey: "global",
};

const RELAYER_LIVE_EVENTS = [
  "relayerRegisteredEvent",
  "relayerRegisteredV2Event",
  "relayerUpdatedEvent",
  "relayerActivatedEvent",
  "relayerUnregisteredEvent",
  "relayerDeactivatedEvent",
  "relayerSlashedEvent",
  "withdrawalEvent",
  "novaWithdrawalEvent",
] as const;

const INDEXED_RELAYER_EVENT_NAMES: ReadonlySet<IndexedRelayerEventName> =
  new Set<IndexedRelayerEventName>(RELAYER_LIVE_EVENTS);

export const relayerModule: SubstreamModule = {
  id: "relayer",
  scopeType: "relayer",

  parseScopeKey(scopeKey: string): EventScope | null {
    return scopeKey === RELAYER_SCOPE.scopeKey ? RELAYER_SCOPE : null;
  },

  createStream(ctx: Context) {
    const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
    return createRelayerStream(ctx, voidify);
  },

  createLiveEventSources(ctx: Context) {
    const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
    return [
      {
        program: voidify.program,
        events: RELAYER_LIVE_EVENTS.map((eventName) => ({
          eventName,
          async toRecord({ event, signature, slot }) {
            const decoded = {
              name: eventName,
              data: event,
            } as DecodedRelayerEvent;
            const pubkey = decoded.data.relayer.toBase58();
            const cfg =
              decoded.name === "relayerRegisteredEvent"
                ? await fetchRelayerConfig(voidify, pubkey, false)
                : null;
            return relayerEventToChainEvent({
              event: decoded,
              signature,
              slot,
              address: ctx.programId,
              config: cfg,
            });
          },
        })),
      },
    ];
  },

  createProjections(store: ProjectionStore) {
    return [new RelayerProjection(store)];
  },

  createClientApi(runtime): RelayerModuleApi {
    return {
      async sync(options) {
        await runtime.sync(RELAYER_SCOPE, options);
      },
      async list() {
        const rows = await runtime.projections.list("relayer");
        return rows.map((row) => relayerRecordFromValue(row.value));
      },
      async get(pubkey) {
        const row = await runtime.projections.get("relayer", pubkey);
        return row ? relayerRecordFromValue(row.value) : null;
      },
      async withdrawals(opts) {
        const rows = await runtime.events.list(RELAYER_SCOPE);
        const denomination = opts?.denomination;
        return pageRecords(
          rows
            .filter((event) => event.eventName === "withdrawalEvent")
            .map(withdrawalRecordFromEvent)
            .filter(
              (record) =>
                denomination === undefined ||
                record.denomination === denomination,
            ),
          opts,
        );
      },
      async novaWithdrawals(opts) {
        const rows = await runtime.events.list(RELAYER_SCOPE);
        const mintAddress =
          opts?.mintAddress === undefined
            ? undefined
            : new PublicKey(opts.mintAddress).toBase58();
        return pageRecords(
          rows
            .filter((event) => event.eventName === "novaWithdrawalEvent")
            .map(novaWithdrawalRecordFromEvent)
            .filter(
              (record) =>
                mintAddress === undefined || record.mint === mintAddress,
            ),
          opts,
        );
      },
      async rebuild() {
        await runtime.rebuildProjection(RELAYER_SCOPE, "relayer");
      },
    };
  },
};

function createRelayerStream(
  ctx: Context,
  voidify: VoidifyProgram,
): EventStreamSpec {
  const counterPda = voidify.relayerEventCounter();
  return {
    id: "relayer",
    scope: RELAYER_SCOPE,
    getChainLastIndex: async () => {
      const counter =
        await voidify.program.account.relayerEventCounter.fetch(counterPda);
      return BigInt(counter.count.toString()) - 1n;
    },
    collectBatches: async function* (
      lastSignature?: string,
      run?: ChainSyncRun,
    ) {
      for await (const transactions of syncTransactionBatches(
        ctx.connection,
        counterPda,
        lastSignature,
        undefined,
        undefined,
        run?.updateProgress,
      )) {
        yield await collectRelayerRecords(transactions, voidify, ctx.programId);
      }
    },
  };
}

async function collectRelayerRecords(
  transactions: TransactionEvent[],
  voidify: VoidifyProgram,
  address: PublicKey,
): Promise<ChainEventRecord[]> {
  const records: ChainEventRecord[] = [];
  for (const tx of transactions) {
    const decoded = parseEventsFromLogs<VoidifyRuntimeEventMap>(
      tx.logs,
      voidify.program.coder.events,
    );
    for (const item of decoded) {
      if (!isIndexedRelayerEventName(item.name)) continue;
      const event = item as DecodedRelayerEvent;
      const pubkey = event.data.relayer.toBase58();
      const cfg =
        event.name === "relayerRegisteredEvent"
          ? await fetchRelayerConfig(voidify, pubkey, true)
          : null;
      records.push(
        relayerEventToChainEvent({
          event,
          signature: tx.signature,
          slot: tx.slot,
          blockTime: tx.blockTime,
          address,
          config: cfg,
        }),
      );
    }
  }
  return records;
}

function relayerEventToChainEvent(args: {
  event: DecodedRelayerEvent;
  signature: string;
  slot?: number | null;
  blockTime?: number | null;
  address: { toBase58(): string };
  config?: { name: string; url: string; feeBps: number } | null;
}): ChainEventRecord {
  const payload = normalizePayload(args.event.data as Record<string, unknown>);
  if (isRelayerRegistrationEvent(args.event.name)) {
    payload.config =
      args.event.name === "relayerRegisteredV2Event"
        ? relayerConfigFromV2Payload(payload)
        : (args.config ?? { name: "", url: "", feeBps: 0 });
  }

  return {
    ...RELAYER_SCOPE,
    eventName: args.event.name,
    eventIndex: BigInt(String(payload.index)),
    signature: args.signature,
    slot: args.slot ?? null,
    blockTime: args.blockTime ?? null,
    address: args.address.toBase58(),
    payload,
    createdAt: Date.now(),
  };
}

function isIndexedRelayerEventName(
  name: string,
): name is IndexedRelayerEventName {
  return INDEXED_RELAYER_EVENT_NAMES.has(name as IndexedRelayerEventName);
}

function isRelayerRegistrationEvent(name: string): boolean {
  return (
    name === "relayerRegisteredEvent" || name === "relayerRegisteredV2Event"
  );
}

function relayerConfigFromV2Payload(payload: Record<string, unknown>): {
  name: string;
  url: string;
  feeBps: number;
} {
  return {
    name: String(payload.name ?? ""),
    url: String(payload.url ?? ""),
    feeBps: Number(payload.feeBps ?? 0),
  };
}

async function fetchRelayerConfig(
  voidify: VoidifyProgram,
  relayerPubkey: string,
  quietNotFound = false,
): Promise<{ name: string; url: string; feeBps: number } | null> {
  try {
    const cfgKey = voidify.relayerConfig(new PublicKey(relayerPubkey));
    const cfg = await voidify.program.account.relayerConfig.fetch(cfgKey);
    return { name: cfg.name, url: cfg.url, feeBps: cfg.feeBps };
  } catch (err) {
    if (!quietNotFound) {
      substreamLogger.warn({ err, relayerPubkey }, "fetchRelayerConfig failed");
    }
    return null;
  }
}

class RelayerProjection implements EventProjection {
  id = "relayer";

  constructor(private store: ProjectionStore) {}

  matches(event: ChainEventRecord): boolean {
    return event.scopeType === "relayer";
  }

  async apply(events: ChainEventRecord[]): Promise<void> {
    const sorted = sortByEventIndex(events);

    for (const event of sorted) {
      const pubkey = relayerPubkeyFromEvent(event);
      if (!pubkey) continue;
      const existing = await this.store.get(this.id, pubkey);
      const current = existing ? valueToRelayerState(existing.value) : null;
      const next = reduceRelayerEvent(current, event);
      if (!next) {
        await this.store.delete(this.id, pubkey);
        continue;
      }
      await this.store.put({
        projectionId: this.id,
        key: pubkey,
        value: relayerStateToValue(next),
        updatedAt: next.lastUpdated,
        lastEventIndex: next.lastEventIndex,
      });
    }
  }
}

function defaultRelayerRecord(pubkey: string): RelayerStateRecord {
  return {
    relayerPubkey: pubkey,
    name: "",
    url: "",
    feeBps: 0,
    stakeAmount: 0n,
    isActive: true,
    totalWithdrawals: 0,
    earnings: [],
    totalTokenDeducted: 0n,
    lastUpdated: Date.now(),
    lastEventIndex: -1n,
  };
}

function reduceRelayerEvent(
  existing: RelayerStateRecord | null,
  event: ChainEventRecord,
): RelayerStateRecord | null {
  const pubkey = relayerPubkeyFromEvent(event);
  if (!pubkey) return existing;

  const record = existing ? { ...existing } : defaultRelayerRecord(pubkey);
  if (event.eventIndex <= record.lastEventIndex) return record;

  switch (event.eventName) {
    case "relayerRegisteredEvent":
    case "relayerRegisteredV2Event": {
      record.stakeAmount = payloadBigInt(event, "stakeAmount");
      record.isActive = true;
      const cfg = event.payload.config as RelayerConfigSnapshot | undefined;
      record.name = String(cfg?.name ?? "");
      record.url = String(cfg?.url ?? "");
      record.feeBps = Number(cfg?.feeBps ?? 0);
      break;
    }
    case "relayerDeactivatedEvent": {
      record.stakeAmount = payloadBigInt(event, "remainingStake");
      record.isActive = false;
      break;
    }
    case "relayerSlashedEvent":
    case "relayerUnregisteredEvent": {
      return null;
    }
    case "relayerUpdatedEvent": {
      if (event.payload.feeBps !== null && event.payload.feeBps !== undefined) {
        record.feeBps = Number(event.payload.feeBps);
      }
      if (event.payload.url !== null && event.payload.url !== undefined) {
        record.url = String(event.payload.url);
      }
      if (
        event.payload.addedAmount !== null &&
        event.payload.addedAmount !== undefined
      ) {
        record.stakeAmount += payloadBigInt(event, "addedAmount");
      }
      break;
    }
    case "relayerActivatedEvent": {
      record.stakeAmount = payloadBigInt(event, "stakeAmount");
      record.isActive = true;
      break;
    }
    case "withdrawalEvent":
    case "novaWithdrawalEvent": {
      const fee = payloadBigInt(event, "fee");
      const treasury = payloadBigInt(event, "treasury");
      const tokenDeducted = payloadBigInt(event, "tokenDeducted");
      record.totalWithdrawals += 1;
      record.earnings = addEarning(
        record.earnings,
        eventMint(event),
        fee + treasury,
      );
      record.totalTokenDeducted += tokenDeducted;
      record.stakeAmount =
        record.stakeAmount >= tokenDeducted
          ? record.stakeAmount - tokenDeducted
          : 0n;
      break;
    }
    default:
      return existing;
  }

  record.lastEventIndex = event.eventIndex;
  record.lastUpdated = Date.now();
  return record;
}

function eventMint(event: ChainEventRecord): string {
  const mint = event.payload.mint;
  return mint === null || mint === undefined || mint === ""
    ? NATIVE_SOL_MINT_ADDRESS
    : String(mint);
}

function addEarning(
  earnings: RelayerRecord["earnings"],
  mint: string,
  amount: bigint,
): RelayerRecord["earnings"] {
  const totals = new Map(earnings.map((item) => [item.mint, item.amount]));
  totals.set(mint, (totals.get(mint) ?? 0n) + amount);
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([earningMint, earningAmount]) => ({
      mint: earningMint,
      amount: earningAmount,
    }));
}

function relayerPubkeyFromEvent(event: ChainEventRecord): string | null {
  const value = event.payload.relayer;
  return value === null || value === undefined ? null : String(value);
}

function withdrawalRecordFromEvent(event: ChainEventRecord): WithdrawalRecord {
  return {
    mint: eventMint(event),
    denomination: payloadBigInt(event, "denomination"),
    recipient: String(event.payload.recipient ?? ""),
    nullifierHash: String(event.payload.nullifierHash ?? ""),
    relayer: String(event.payload.relayer ?? ""),
    fee: payloadBigInt(event, "fee"),
    treasury: payloadBigInt(event, "treasury"),
    tokenDeducted: payloadBigInt(event, "tokenDeducted"),
    index: Number(event.eventIndex),
    signature: event.signature,
    slot: event.slot,
    blockTime: event.blockTime,
    createdAt: event.createdAt,
  };
}

function novaWithdrawalRecordFromEvent(
  event: ChainEventRecord,
): NovaWithdrawalRecord {
  return withdrawalRecordFromEvent(event);
}

function relayerStateToValue(state: RelayerStateRecord): ProjectionStateValue {
  return {
    relayerPubkey: state.relayerPubkey,
    name: state.name,
    url: state.url,
    feeBps: state.feeBps,
    stakeAmount: state.stakeAmount.toString(),
    isActive: state.isActive,
    totalWithdrawals: state.totalWithdrawals,
    earnings: state.earnings.map((earning) => ({
      mint: earning.mint,
      amount: earning.amount.toString(),
    })),
    totalTokenDeducted: state.totalTokenDeducted.toString(),
    lastUpdated: state.lastUpdated,
    lastEventIndex: state.lastEventIndex.toString(),
  };
}

function valueToRelayerState(value: ProjectionStateValue): RelayerStateRecord {
  return {
    relayerPubkey: String(value.relayerPubkey),
    name: String(value.name ?? ""),
    url: String(value.url ?? ""),
    feeBps: Number(value.feeBps ?? 0),
    stakeAmount: BigInt(String(value.stakeAmount ?? "0")),
    isActive: Boolean(value.isActive),
    totalWithdrawals: Number(value.totalWithdrawals ?? 0),
    earnings: earningsFromValue(value.earnings),
    totalTokenDeducted: BigInt(String(value.totalTokenDeducted ?? "0")),
    lastUpdated: Number(value.lastUpdated ?? Date.now()),
    lastEventIndex: BigInt(String(value.lastEventIndex ?? "-1")),
  };
}

function earningsFromValue(value: unknown): RelayerRecord["earnings"] {
  if (!Array.isArray(value)) {
    throw new TypeError("Invalid relayer projection: earnings must be an array");
  }
  const earnings = value.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("mint" in item) ||
      !("amount" in item)
    ) {
      throw new TypeError("Invalid relayer projection earning entry");
    }
    return {
      mint: String(item.mint),
      amount: BigInt(String(item.amount)),
    };
  });
  return earnings.sort((left, right) => left.mint.localeCompare(right.mint));
}

function relayerRecordFromValue(value: ProjectionStateValue): RelayerRecord {
  const { lastEventIndex: _lastEventIndex, ...record } =
    valueToRelayerState(value);
  return record;
}
