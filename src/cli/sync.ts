import type { SyncStatusReporter } from "@/substream/types.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";

export interface IndexedOutputInput {
  output?: string;
}

export interface IndexedOutputOptions {
  output?: string;
  sync: ChainSyncOptions;
}

export function syncOptions(reporter: SyncStatusReporter): ChainSyncOptions {
  return { reporter };
}

export function indexedOutputOptions(
  options: IndexedOutputInput,
  reporter: SyncStatusReporter,
): IndexedOutputOptions {
  return {
    output: options.output,
    sync: syncOptions(reporter),
  };
}
