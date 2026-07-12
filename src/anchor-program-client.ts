import { Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111",
);

/** Shared connection, IDL, and PDA plumbing for the program-specific clients. */
export abstract class AnchorProgramClient<TIdl extends Idl> {
  static readonly BPF_LOADER_UPGRADEABLE_PROGRAM_ID =
    BPF_LOADER_UPGRADEABLE_PROGRAM_ID;

  private readonly connection: Connection;
  private readonly idl: unknown;
  private readonly id: PublicKey;
  private anchorProgram: Program<TIdl> | null = null;

  protected constructor(
    connection: Connection,
    programId: PublicKey,
    idl: unknown,
  ) {
    this.connection = connection;
    this.id = programId;
    this.idl = idl;
  }

  get program(): Program<TIdl> {
    if (!this.anchorProgram) {
      this.anchorProgram = new Program<TIdl>(this.prepareIdl(), {
        connection: this.connection,
      });
    }
    return this.anchorProgram;
  }

  get programId(): PublicKey {
    return this.id;
  }

  get rpcConnection(): Connection {
    return this.connection;
  }

  programData(): PublicKey {
    return this.derivePda(
      [this.id.toBuffer()],
      AnchorProgramClient.BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
    );
  }

  protected derivePda(
    seeds: Array<Buffer | Uint8Array>,
    programId: PublicKey = this.id,
  ): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, programId)[0];
  }

  /** Override for narrowly scoped compatibility fixes to generated IDLs. */
  protected normalizeIdl(idl: Idl): Idl {
    return idl;
  }

  private prepareIdl(): TIdl {
    if (!isIdl(this.idl)) {
      throw new TypeError("Invalid Anchor IDL");
    }

    // Never mutate the imported module singleton when selecting a program ID.
    const normalized = this.normalizeIdl({
      ...this.idl,
      address: this.id.toBase58(),
    });

    // Generated Anchor types encode the deployed address as a string literal.
    // The runtime client intentionally permits a caller-provided program ID.
    return normalized as TIdl;
  }
}

function isIdl(value: unknown): value is Idl {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.address === "string" &&
    !!candidate.metadata &&
    typeof candidate.metadata === "object" &&
    Array.isArray(candidate.instructions)
  );
}
