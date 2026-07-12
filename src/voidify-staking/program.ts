import { Connection, PublicKey } from "@solana/web3.js";
import {
  IDL,
  type VoidifyStaking,
} from "@/idl/voidify-staking/idl.js";
import { AnchorProgramClient } from "@/anchor-program-client.js";
import { getConstSeed } from "@/utils/idl-seed.js";

export class VoidifyStakingProgram extends AnchorProgramClient<VoidifyStaking> {
  static readonly STAKING_EVENT_COUNTER_SEED = getConstSeed(
    "staking_event_counter",
  );

  constructor(connection: Connection, programId: PublicKey) {
    super(connection, programId, IDL);
  }

  stakingEventCounter(): PublicKey {
    return this.derivePda([VoidifyStakingProgram.STAKING_EVENT_COUNTER_SEED]);
  }
}
