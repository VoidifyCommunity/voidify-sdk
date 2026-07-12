import { SubstreamModuleRegistry } from "@/substream/chain/registry.js";
import { depositModule, type DepositModuleApi } from "./classic/deposit.js";
import { novaModule, type NovaModuleApi } from "./nova.js";
import { relayerModule, type RelayerModuleApi } from "./relayer.js";
import { stakingModule, type StakingModuleApi } from "./staking.js";

export interface BuiltinSubstreamModuleApis {
  deposit: DepositModuleApi;
  nova: NovaModuleApi;
  relayer: RelayerModuleApi;
  staking: StakingModuleApi;
}

export const substreamModules = [
  depositModule,
  novaModule,
  relayerModule,
  stakingModule,
] as const;

export function createSubstreamRegistry(): SubstreamModuleRegistry {
  return new SubstreamModuleRegistry([...substreamModules]);
}

export type { DepositModuleApi } from "./classic/deposit.js";
export type { NovaModuleApi } from "./nova.js";
export type { RelayerModuleApi } from "./relayer.js";
export type { StakingModuleApi } from "./staking.js";
