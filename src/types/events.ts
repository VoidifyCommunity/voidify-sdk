import type { IdlEvents } from "@coral-xyz/anchor";
import type { Voidify } from "@/idl/voidify/idl.js";
import type { VoidifyStaking } from "@/idl/voidify-staking/idl.js";

export type VoidifyEventMap = IdlEvents<Voidify>;
export type VoidifyRuntimeEventMap = VoidifyEventMap;
export type VoidifyEventName = keyof VoidifyRuntimeEventMap;
export type VoidifyStakingEventMap = IdlEvents<VoidifyStaking>;
export type VoidifyStakingEventName = keyof VoidifyStakingEventMap;

export type DepositEvent = VoidifyEventMap["depositEvent"];

export type WithdrawalEvent = VoidifyEventMap["withdrawalEvent"];

export type DirectWithdrawalEvent = VoidifyEventMap["directWithdrawalEvent"];

export type NovaCommitmentEvent = VoidifyRuntimeEventMap["novaCommitmentEvent"];
export type NovaDepositEvent = VoidifyEventMap["novaDepositEvent"];
export type NovaWithdrawalEvent = VoidifyRuntimeEventMap["novaWithdrawalEvent"];

export type RelayerRegisteredEvent = VoidifyEventMap["relayerRegisteredEvent"];
export type RelayerRegisteredV2Event =
  VoidifyEventMap["relayerRegisteredV2Event"];
export type RelayerUnregisteredEvent =
  VoidifyEventMap["relayerUnregisteredEvent"];
export type RelayerDeactivatedEvent =
  VoidifyEventMap["relayerDeactivatedEvent"];
export type RelayerSlashedEvent = VoidifyEventMap["relayerSlashedEvent"];

export type RelayerUpdatedEvent = VoidifyEventMap["relayerUpdatedEvent"];

export type RelayerActivatedEvent = VoidifyEventMap["relayerActivatedEvent"];

export type DelegatedEvent = VoidifyStakingEventMap["delegatedEvent"];
export type RewardsClaimedEvent = VoidifyStakingEventMap["rewardsClaimedEvent"];
export type StakedEvent = VoidifyStakingEventMap["stakedEvent"];
export type TokensLockedEvent = VoidifyStakingEventMap["tokensLockedEvent"];
export type UndelegatedEvent = VoidifyStakingEventMap["undelegatedEvent"];
export type UnstakedEvent = VoidifyStakingEventMap["unstakedEvent"];
