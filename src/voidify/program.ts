import type { Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import type { Voidify } from "@/idl/voidify/idl.js";
import idl from "@/idl/voidify/idl.json" with { type: "json" };
import { AnchorProgramClient } from "@/anchor-program-client.js";
import { getConstSeed } from "@/utils/idl-seed.js";
import { NATIVE_SOL_MINT_ADDRESS } from "./nova/note.js";

export interface RelayerConfigView {
  relayer: PublicKey;
  name: string;
  url: string;
  feeBps: number;
  bump: number;
}

export interface SubstreamRegistrationView {
  owner: PublicKey;
  url: string;
  bump: number;
}

type StructFields = NonNullable<
  Extract<
    NonNullable<Idl["types"]>[number]["type"],
    { kind: "struct" }
  >["fields"]
>;
type NamedStructFields = Extract<StructFields, Array<{ name: string }>>;

function hasNamedFields(
  fields: StructFields | undefined,
): fields is NamedStructFields {
  return (
    Array.isArray(fields) &&
    fields.every(
      (field) => !!field && typeof field === "object" && "name" in field,
    )
  );
}

export class VoidifyProgram extends AnchorProgramClient<Voidify> {
  static readonly SEEDS = {
    STAKE_CONFIG: getConstSeed("stake_config"),
    TREASURY_CONFIG: getConstSeed("treasury_config"),
    ORACLE_CONFIG: getConstSeed("oracle_config"),
    POOL: getConstSeed("pool"),
    NOVA_POOL: getConstSeed("nova_pool"),
    NOVA_NULLIFIER: getConstSeed("nova_nullifier"),
    NOVA_PENDING_WITHDRAW: getConstSeed("nova_pending_withdraw"),
    NOVA_PENDING_DIRECT_WITHDRAW: getConstSeed(
      "nova_pending_direct_withdraw",
    ),
    NOVA_EVENT_COUNTER: getConstSeed("nova_event_counter"),
    TREASURY: getConstSeed("treasury"),
    NOVA_POOL_TREASURY: getConstSeed("nova_treasury"),
    COMMITMENT: getConstSeed("commitment"),
    NULLIFIER: getConstSeed("nullifier"),
    RELAYER_CONFIG: getConstSeed("relayer_config"),
    RELAYER_STAKE: getConstSeed("relayer_stake"),
    RELAYER_STAKE_VAULT: getConstSeed("relayer-stake-vault"),
    RELAYER_EVENT_COUNTER: getConstSeed("relayer_event_counter"),
    SUBSTREAM_CONFIG: getConstSeed("substream_config"),
  } as const;

  constructor(connection: Connection, programId: PublicKey) {
    super(connection, programId, idl);
  }

  protected override normalizeIdl(rawIdl: Idl): Idl {
    const types = rawIdl.types?.map((type) => {
      if (
        type.name !== "NovaDepositExtData" ||
        type.type.kind !== "struct" ||
        !hasNamedFields(type.type.fields)
      ) {
        return type;
      }

      return {
        ...type,
        type: {
          ...type.type,
          fields: type.type.fields.filter(
            (field) => field.name !== "recipient" && field.name !== "relayer",
          ),
        },
      };
    });

    return { ...rawIdl, types };
  }

  stakeConfig(): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.STAKE_CONFIG]);
  }

  treasuryConfig(): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.TREASURY_CONFIG]);
  }

  oracleConfig(mint: PublicKey | string = NATIVE_SOL_MINT_ADDRESS): PublicKey {
    const mintPubkey = mint instanceof PublicKey ? mint : new PublicKey(mint);
    return this.derivePda([
      VoidifyProgram.SEEDS.ORACLE_CONFIG,
      mintPubkey.toBuffer(),
    ]);
  }

  pool(denomination: number | bigint): PublicKey {
    const denominationBuffer = Buffer.alloc(8);
    denominationBuffer.writeBigUInt64BE(BigInt(denomination));

    return this.derivePda([VoidifyProgram.SEEDS.POOL, denominationBuffer]);
  }

  novaPool(mint: PublicKey | string = NATIVE_SOL_MINT_ADDRESS): PublicKey {
    const mintPubkey = mint instanceof PublicKey ? mint : new PublicKey(mint);
    return this.derivePda([
      VoidifyProgram.SEEDS.NOVA_POOL,
      mintPubkey.toBuffer(),
    ]);
  }

  novaNullifier(nullifier: Uint8Array): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.NOVA_NULLIFIER,
      Buffer.from(nullifier),
    ]);
  }

  novaPendingWithdraw(inputNullifier: Uint8Array): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.NOVA_PENDING_WITHDRAW,
      Buffer.from(inputNullifier),
    ]);
  }

  novaPendingDirectWithdraw(inputNullifier: Uint8Array): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.NOVA_PENDING_DIRECT_WITHDRAW,
      Buffer.from(inputNullifier),
    ]);
  }

  treasury(mint?: PublicKey | string): PublicKey {
    const seeds: Array<Buffer | Uint8Array> = [VoidifyProgram.SEEDS.TREASURY];
    if (mint !== undefined) {
      const mintPubkey = mint instanceof PublicKey ? mint : new PublicKey(mint);
      seeds.push(mintPubkey.toBuffer());
    }
    return this.derivePda(seeds);
  }

  novaPoolTreasury(mint?: PublicKey | string): PublicKey {
    const seeds: Array<Buffer | Uint8Array> = [
      VoidifyProgram.SEEDS.NOVA_POOL_TREASURY,
    ];
    if (mint !== undefined) {
      const mintPubkey = mint instanceof PublicKey ? mint : new PublicKey(mint);
      seeds.push(mintPubkey.toBuffer());
    }
    return this.derivePda(seeds);
  }

  commitment(commitment: Uint8Array): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.COMMITMENT, commitment]);
  }

  nullifier(nullifierHash: Uint8Array): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.NULLIFIER, nullifierHash]);
  }

  relayerConfig(relayerPubkey: PublicKey): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.RELAYER_CONFIG,
      relayerPubkey.toBuffer(),
    ]);
  }

  relayerStake(relayerPubkey: PublicKey): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.RELAYER_STAKE,
      relayerPubkey.toBuffer(),
    ]);
  }

  relayerStakeVault(relayerPubkey: PublicKey): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.RELAYER_STAKE_VAULT,
      relayerPubkey.toBuffer(),
    ]);
  }

  relayerEventCounter(): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.RELAYER_EVENT_COUNTER]);
  }

  novaEventCounter(): PublicKey {
    return this.derivePda([VoidifyProgram.SEEDS.NOVA_EVENT_COUNTER]);
  }

  substreamRegistration(owner: PublicKey): PublicKey {
    return this.derivePda([
      VoidifyProgram.SEEDS.SUBSTREAM_CONFIG,
      owner.toBuffer(),
    ]);
  }

  async getDirectWithdrawBps(): Promise<number> {
    const treasuryConfig = await this.program.account.treasuryConfig.fetch(
      this.treasuryConfig(),
    );
    return treasuryConfig.directWithdrawBps as number;
  }

  async getTreasuryBps(): Promise<number> {
    const treasuryConfig = await this.program.account.treasuryConfig.fetch(
      this.treasuryConfig(),
    );
    return treasuryConfig.treasuryBps as number;
  }

  async getRelayerByPubkey(
    relayerPubkey: PublicKey,
  ): Promise<RelayerConfigView | null> {
    try {
      const data = await this.program.account.relayerConfig.fetch(
        this.relayerConfig(relayerPubkey),
      );
      return {
        relayer: data.relayer,
        name: data.name as string,
        url: data.url as string,
        feeBps: data.feeBps as number,
        bump: data.bump as number,
      };
    } catch {
      return null;
    }
  }

  async getSubstreamRegistration(
    owner: PublicKey,
  ): Promise<SubstreamRegistrationView | null> {
    try {
      const data = await this.program.account.substreamConfig.fetch(
        this.substreamRegistration(owner),
      );
      return {
        owner: data.owner,
        url: data.url as string,
        bump: data.bump as number,
      };
    } catch {
      return null;
    }
  }

  async listSubstreamRegistrations(): Promise<SubstreamRegistrationView[]> {
    const accounts = await this.program.account.substreamConfig.all();
    return accounts
      .map(({ account }) => ({
        owner: account.owner as PublicKey,
        url: account.url as string,
        bump: account.bump as number,
      }))
      .sort((a, b) => a.owner.toBase58().localeCompare(b.owner.toBase58()));
  }
}
