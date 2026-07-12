import { PublicKey } from "@solana/web3.js";
import type { Context } from "@/context.js";
import type {
  NovaCommitmentEvent,
  NovaDepositEvent,
  VoidifyRuntimeEventMap,
} from "@/types/events.js";
import { bytesToBase64, bytesToBigInt } from "@/utils/bytes.js";
import type {
  ChainEventPayload,
  ChainEventRecord,
  EventCursor,
  EventScope,
  NovaCommitmentRecord,
  NovaDepositRecord,
} from "@/substream/types.js";
import type {
  SubstreamModule,
  SubstreamModuleRuntime,
} from "@/substream/chain/registry.js";
import type {
  ChainSyncRun,
  ChainSyncOptions,
  EventStreamSpec,
} from "@/substream/chain/index.js";
import { parseEventsFromLogs, toBigInt } from "@/utils/anchor-events.js";
import {
  syncTransactionBatches,
  type TransactionEvent,
} from "@/substream/chain/utils.js";
import { pageRecords } from "@/substream/modules/common.js";
import { VoidifyProgram } from "@/voidify/program.js";

const NOVA_COMMITMENT_EVENT_NAME = "novaCommitmentEvent";
const NOVA_DEPOSIT_EVENT_NAME = "novaDepositEvent";
const NOVA_GLOBAL_SCOPE_KEY = "all";

export interface NovaModuleApi {
  sync(mintAddress?: string, options?: ChainSyncOptions): Promise<void>;
  commitments(
    mintAddress?: string,
    opts?: {
      offset?: number;
      limit?: number;
    },
  ): Promise<NovaCommitmentRecord[]>;
  deposits(
    mintAddress?: string,
    opts?: {
      offset?: number;
      limit?: number;
    },
  ): Promise<NovaDepositRecord[]>;
  getAfter(
    mintAddress?: string,
    afterIndex?: bigint,
  ): Promise<NovaCommitmentRecord[]>;
  count(mintAddress?: string): Promise<number>;
  getCursor(mintAddress?: string): Promise<EventCursor | null>;
}

export function novaScope(_mintAddress?: string): EventScope {
  return novaGlobalScope();
}

export function novaGlobalScope(): EventScope {
  return { scopeType: "nova", scopeKey: NOVA_GLOBAL_SCOPE_KEY };
}

function normalizeMintAddress(mintAddress: string): string {
  return new PublicKey(mintAddress).toBase58();
}

export const novaModule: SubstreamModule = {
  id: "nova",
  scopeType: "nova",

  parseScopeKey(scopeKey: string): EventScope | null {
    return scopeKey === NOVA_GLOBAL_SCOPE_KEY ? novaGlobalScope() : null;
  },

  createStream(ctx: Context, scope: EventScope) {
    const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
    return createNovaStream(ctx, voidify, scope);
  },

  createLiveEventSources(ctx: Context) {
    const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
    return [
      {
        program: voidify.program,
        events: [
          {
            eventName: NOVA_COMMITMENT_EVENT_NAME,
            async toRecord({ event, signature, slot }) {
              const commitmentEvent = event as NovaCommitmentEvent;
              const mint = novaCommitmentMint(commitmentEvent);
              return novaCommitmentToChainEvent({
                event: commitmentEvent,
                signature,
                slot,
                address: voidify.novaPool(mint),
              });
            },
          },
          {
            eventName: NOVA_DEPOSIT_EVENT_NAME,
            async toRecord({ event, signature, slot }) {
              const depositEvent = event as NovaDepositEvent;
              const mint = novaDepositMint(depositEvent);
              return novaDepositToChainEvent({
                event: depositEvent,
                signature,
                slot,
                address: voidify.novaPool(mint),
              });
            },
          },
        ],
      },
    ];
  },

  createClientApi(runtime): NovaModuleApi {
    return {
      async sync(mintAddress, options) {
        if (mintAddress !== undefined) normalizeMintAddress(mintAddress);
        await runtime.sync(novaScope(mintAddress), options);
      },
      async commitments(mintAddress, opts) {
        if (mintAddress === undefined) {
          const rows = await runtime.events.list(novaGlobalScope());
          return pageRecords(
            rows.filter(isNovaCommitmentRecord).map(novaCommitmentFromEvent),
            opts,
          );
        }
        const records = await listNovaCommitmentsForMint(runtime, mintAddress);
        return pageRecords(records, opts);
      },
      async deposits(mintAddress, opts) {
        if (mintAddress === undefined) {
          const rows = await runtime.events.list(novaGlobalScope());
          return pageRecords(
            rows.filter(isNovaDepositRecord).map(novaDepositFromEvent),
            opts,
          );
        }
        const records = await listNovaDepositsForMint(runtime, mintAddress);
        return pageRecords(records, opts);
      },
      async getAfter(mintAddress, afterIndex) {
        const rows = await runtime.events.getAfter(
          novaGlobalScope(),
          afterIndex,
        );
        const commitments = rows.filter(isNovaCommitmentRecord);
        if (mintAddress === undefined) {
          return commitments.map(novaCommitmentFromEvent);
        }
        return commitments
          .map(novaCommitmentFromEvent)
          .filter(
            (record) => record.mint === normalizeMintAddress(mintAddress),
          );
      },
      async count(mintAddress) {
        if (mintAddress === undefined) {
          const rows = await runtime.events.list(novaGlobalScope());
          return rows.filter(isNovaCommitmentRecord).length;
        }
        return (await listNovaCommitmentsForMint(runtime, mintAddress)).length;
      },
      async getCursor(mintAddress) {
        if (mintAddress !== undefined) normalizeMintAddress(mintAddress);
        return runtime.events.getCursor(novaGlobalScope());
      },
    };
  },
};

function createNovaStream(
  ctx: Context,
  voidify: VoidifyProgram,
  scope: EventScope,
): EventStreamSpec {
  const counterPda = voidify.novaEventCounter();
  return {
    id: "nova",
    scope,
    getChainLastIndex: async () => {
      try {
        const counter =
          await voidify.program.account.novaEventCounter.fetch(counterPda);
        return BigInt(counter.count.toString()) - 1n;
      } catch {
        return -1n;
      }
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
        yield collectNovaRecords(transactions, voidify);
      }
    },
  };
}

function collectNovaRecords(
  transactions: TransactionEvent[],
  voidify: VoidifyProgram,
): ChainEventRecord[] {
  const records: ChainEventRecord[] = [];
  for (const tx of transactions) {
    const decoded = parseEventsFromLogs<VoidifyRuntimeEventMap>(
      tx.logs,
      voidify.program.coder.events,
    );
    for (const item of decoded) {
      if (item.name === NOVA_COMMITMENT_EVENT_NAME) {
        const event = item.data as NovaCommitmentEvent;
        const mint = novaCommitmentMint(event);
        records.push(
          novaCommitmentToChainEvent({
            event,
            signature: tx.signature,
            slot: tx.slot,
            blockTime: tx.blockTime,
            address: voidify.novaPool(mint),
          }),
        );
      }
      if (item.name === NOVA_DEPOSIT_EVENT_NAME) {
        const event = item.data as NovaDepositEvent;
        const mint = novaDepositMint(event);
        records.push(
          novaDepositToChainEvent({
            event,
            signature: tx.signature,
            slot: tx.slot,
            blockTime: tx.blockTime,
            address: voidify.novaPool(mint),
          }),
        );
      }
    }
  }
  return records;
}

async function listNovaCommitmentsForMint(
  runtime: SubstreamModuleRuntime,
  mintAddress: string,
): Promise<NovaCommitmentRecord[]> {
  const mint = normalizeMintAddress(mintAddress);
  const rows = await runtime.events.list(novaGlobalScope());
  return rows
    .filter(isNovaCommitmentRecord)
    .map(novaCommitmentFromEvent)
    .filter((record) => record.mint === mint);
}

async function listNovaDepositsForMint(
  runtime: SubstreamModuleRuntime,
  mintAddress: string,
): Promise<NovaDepositRecord[]> {
  const mint = normalizeMintAddress(mintAddress);
  const rows = await runtime.events.list(novaGlobalScope());
  return rows
    .filter(isNovaDepositRecord)
    .map(novaDepositFromEvent)
    .filter((record) => record.mint === mint);
}

function novaCommitmentMint(event: NovaCommitmentEvent): PublicKey {
  return event.mint;
}

function novaDepositMint(event: NovaDepositEvent): PublicKey {
  return event.mint;
}

function novaCommitmentToChainEvent(args: {
  event: NovaCommitmentEvent;
  signature: string;
  slot?: number | null;
  blockTime?: number | null;
  address: { toBase58(): string };
}): ChainEventRecord {
  const event = args.event;
  const index = Number(toBigInt(event.index));
  const leafIndex = Number(toBigInt(event.leafIndex));
  const commitmentBytes = Uint8Array.from(event.commitment);
  const mint = novaCommitmentMint(args.event).toBase58();
  const encryptedOutputBytes = Uint8Array.from(event.encryptedOutput);
  const payload: ChainEventPayload = {
    mint,
    commitment: bytesToBigInt(commitmentBytes).toString(),
    encryptedOutput: bytesToBase64(encryptedOutputBytes),
    index,
    leafIndex,
  };

  return {
    ...novaGlobalScope(),
    eventName: NOVA_COMMITMENT_EVENT_NAME,
    eventIndex: BigInt(index),
    signature: args.signature,
    slot: args.slot ?? null,
    blockTime: args.blockTime ?? null,
    address: args.address.toBase58(),
    payload,
    createdAt: Date.now(),
  };
}

function novaDepositToChainEvent(args: {
  event: NovaDepositEvent;
  signature: string;
  slot?: number | null;
  blockTime?: number | null;
  address: { toBase58(): string };
}): ChainEventRecord {
  const event = args.event as NovaDepositEvent & {
    depositor: { toBase58?: () => string; toString(): string };
  };
  const index = Number(toBigInt(event.index));
  const commitmentBytes = Uint8Array.from(event.commitment);
  const mint = novaDepositMint(args.event).toBase58();
  const payload: ChainEventPayload = {
    depositor: event.depositor.toBase58?.() ?? event.depositor.toString(),
    mint,
    denomination: toBigInt(event.denomination).toString(),
    commitment: bytesToBigInt(commitmentBytes).toString(),
    index,
    timestamp: toBigInt(event.timestamp).toString(),
  };

  return {
    ...novaGlobalScope(),
    eventName: NOVA_DEPOSIT_EVENT_NAME,
    eventIndex: BigInt(index),
    signature: args.signature,
    slot: args.slot ?? null,
    blockTime: args.blockTime ?? null,
    address: args.address.toBase58(),
    payload,
    createdAt: Date.now(),
  };
}

function novaCommitmentFromEvent(
  event: ChainEventRecord,
): NovaCommitmentRecord {
  return {
    mint: String(event.payload.mint ?? ""),
    commitment: String(event.payload.commitment),
    encryptedOutput: String(event.payload.encryptedOutput),
    index: Number(event.payload.index),
    leafIndex: Number(event.payload.leafIndex ?? event.payload.index),
    signature: event.signature,
    slot: event.slot,
    blockTime: event.blockTime,
  };
}

function novaDepositFromEvent(event: ChainEventRecord): NovaDepositRecord {
  return {
    depositor: String(event.payload.depositor),
    mint: String(event.payload.mint ?? ""),
    denomination: BigInt(String(event.payload.denomination)),
    commitment: String(event.payload.commitment),
    index: Number(event.payload.index),
    timestamp: Number(BigInt(String(event.payload.timestamp))),
    signature: event.signature,
    slot: event.slot,
    blockTime: event.blockTime,
  };
}

function isNovaCommitmentRecord(event: ChainEventRecord): boolean {
  return event.eventName === NOVA_COMMITMENT_EVENT_NAME;
}

function isNovaDepositRecord(event: ChainEventRecord): boolean {
  return event.eventName === NOVA_DEPOSIT_EVENT_NAME;
}
