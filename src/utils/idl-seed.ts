export type VoidifyConstSeed =
  | "stake_config"
  | "treasury_config"
  | "oracle_config"
  | "pool"
  | "nova_pool"
  | "nova_nullifier"
  | "nova_pending_withdraw"
  | "nova_pending_direct_withdraw"
  | "nova_event_counter"
  | "treasury"
  | "nova_treasury"
  | "commitment"
  | "nullifier"
  | "relayer_config"
  | "relayer_stake"
  | "relayer-stake-vault"
  | "relayer_event_counter"
  | "substream_config"
  | "staking_event_counter";

export function getConstSeed(name: VoidifyConstSeed): Buffer {
  return Buffer.from(name);
}
