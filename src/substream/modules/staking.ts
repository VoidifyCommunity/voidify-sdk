import { PublicKey } from "@solana/web3.js";
import type { Context } from "@/context.js";
import type {
  ChainEventRecord,
  EventCursor,
  EventScope,
} from "@/substream/types.js";
import type { SubstreamModule } from "@/substream/chain/registry.js";
import type {
  ChainSyncRun,
  ChainSyncOptions,
  EventStreamSpec,
} from "@/substream/chain/index.js";
import { normalizePayload } from "@/substream/chain/events.js";
import type {
  VoidifyStakingEventMap,
  VoidifyStakingEventName,
} from "@/types/events.js";
import {
  parseEventsFromLogs,
  type DecodedEvent,
} from "@/utils/anchor-events.js";
import {
  syncTransactionBatches,
  type TransactionEvent,
} from "@/substream/chain/utils.js";
import { sortByEventIndex } from "@/substream/modules/common.js";
import { VoidifyStakingProgram } from "@/voidify-staking/program.js";

export interface StakingModuleApi {
  sync(options?: ChainSyncOptions): Promise<void>;
  list(opts?: { offset?: number; limit?: number }): Promise<ChainEventRecord[]>;
  getAfter(afterIndex?: bigint): Promise<ChainEventRecord[]>;
  count(): Promise<number>;
  getCursor(): Promise<EventCursor | null>;
}

type IndexedStakingEventName =
  | "delegatedEvent"
  | "rewardsClaimedEvent"
  | "stakedEvent"
  | "tokensLockedEvent"
  | "undelegatedEvent"
  | "unstakedEvent";

type DecodedStakingEvent = DecodedEvent<
  VoidifyStakingEventMap,
  IndexedStakingEventName
>;

export const STAKING_SCOPE: EventScope = {
  scopeType: "staking",
  scopeKey: "global",
};

const STAKING_LIVE_EVENTS: IndexedStakingEventName[] = [
  "delegatedEvent",
  "rewardsClaimedEvent",
  "stakedEvent",
  "tokensLockedEvent",
  "undelegatedEvent",
  "unstakedEvent",
];

const INDEXED_STAKING_EVENT_NAMES = new Set<IndexedStakingEventName>(
  STAKING_LIVE_EVENTS,
);

export const stakingModule: SubstreamModule = {
  id: "staking",
  scopeType: STAKING_SCOPE.scopeType,

  parseScopeKey(scopeKey) {
    return scopeKey === STAKING_SCOPE.scopeKey ? STAKING_SCOPE : null;
  },

  createStream(ctx) {
    return createStakingStream(ctx);
  },

  createLiveEventSources(ctx) {
    if (!ctx.hasStakingProgramId()) return [];
    const staking = new VoidifyStakingProgram(
      ctx.connection,
      ctx.stakingProgramId,
    );
    return [
      {
        program: staking.program,
        events: STAKING_LIVE_EVENTS.map((eventName) => ({
          eventName,
          async toRecord({ event, signature, slot }) {
            return stakingEventToChainEvent({
              event: { name: eventName, data: event } as DecodedStakingEvent,
              signature,
              slot,
              address: staking.programId,
            });
          },
        })),
      },
    ];
  },

  createClientApi(runtime): StakingModuleApi {
    return {
      async sync(options) {
        await runtime.sync(STAKING_SCOPE, options);
      },
      async list(opts) {
        return runtime.events.list(STAKING_SCOPE, opts);
      },
      async getAfter(afterIndex) {
        return runtime.events.getAfter(STAKING_SCOPE, afterIndex);
      },
      async count() {
        return runtime.events.count(STAKING_SCOPE);
      },
      async getCursor() {
        return runtime.events.getCursor(STAKING_SCOPE);
      },
    };
  },
};

function createStakingStream(ctx: Context): EventStreamSpec {
  const staking = new VoidifyStakingProgram(
    ctx.connection,
    ctx.stakingProgramId,
  );
  const counterPda = staking.stakingEventCounter();
  return {
    id: "staking",
    scope: STAKING_SCOPE,
    getChainLastIndex: async () => {
      const counter =
        await staking.program.account.stakingEventCounter.fetch(counterPda);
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
        yield collectStakingRecords(transactions, staking);
      }
    },
  };
}

function collectStakingRecords(
  transactions: TransactionEvent[],
  staking: VoidifyStakingProgram,
): ChainEventRecord[] {
  const records: ChainEventRecord[] = [];
  for (const tx of transactions) {
    const decoded = parseEventsFromLogs<VoidifyStakingEventMap>(
      tx.logs,
      staking.program.coder.events,
    );
    for (const item of decoded) {
      if (!isIndexedStakingEventName(item.name)) continue;
      records.push(
        stakingEventToChainEvent({
          event: item as DecodedStakingEvent,
          signature: tx.signature,
          slot: tx.slot,
          blockTime: tx.blockTime,
          address: staking.programId,
        }),
      );
    }
  }
  return sortByEventIndex(records);
}

function stakingEventToChainEvent(args: {
  event: DecodedStakingEvent;
  signature: string;
  slot?: number | null;
  blockTime?: number | null;
  address: PublicKey;
}): ChainEventRecord {
  const payload = normalizePayload(args.event.data as Record<string, unknown>);
  return {
    ...STAKING_SCOPE,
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

function isIndexedStakingEventName(
  name: VoidifyStakingEventName | string,
): name is IndexedStakingEventName {
  return INDEXED_STAKING_EVENT_NAMES.has(name as IndexedStakingEventName);
}
