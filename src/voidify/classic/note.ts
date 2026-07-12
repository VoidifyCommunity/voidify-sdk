import { Context } from "@/context.js";
import { SubstreamCliClient } from "@/substream/client.js";
import { bigIntToBytes } from "@/utils/bytes.js";
import { randomFieldElement } from "@/utils/field.js";
import { VoidifyProgram } from "../program.js";
import { parseUnits, formatUnits } from "@/utils/amount.js";

export class NoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoteError";
  }
}

export const TOKEN_DECIMALS: Record<string, number> = {
  SOL: 9,
};

export type NoteVerificationStatus = "available" | "used" | "invalid";

export interface NoteVerificationResult {
  status: NoteVerificationStatus;
  note?: Note;
  reason?: string;
}

function decimalsForToken(token: string): number {
  const d = TOKEN_DECIMALS[token];
  if (d === undefined) {
    throw new NoteError(`Unknown token "${token}" — add to TOKEN_DECIMALS`);
  }
  return d;
}

export class Note {
  readonly token: string;
  readonly amount: string;
  readonly amountRaw: bigint;
  readonly nullifier: string;
  readonly secret: string;
  readonly commitment: string;
  readonly nullifierHash: string;

  private constructor(
    token: string,
    amount: string,
    amountRaw: bigint,
    nullifier: string,
    secret: string,
    commitment: string,
    nullifierHash: string,
  ) {
    this.token = token;
    this.amount = amount;
    this.amountRaw = amountRaw;
    this.nullifier = nullifier;
    this.secret = secret;
    this.commitment = commitment;
    this.nullifierHash = nullifierHash;
  }

  static async generate(
    uiAmount: string,
    token: string = "SOL",
  ): Promise<Note> {
    const decimals = decimalsForToken(token);
    const amountRaw = parseUnits(uiAmount, decimals);

    const normalized = formatUnits(amountRaw, decimals);

    const nullifier = randomFieldElement();
    const secret = randomFieldElement();
    const { commitment, nullifierHash } = await Note.computeHashes(
      nullifier,
      secret,
      amountRaw,
    );

    return new Note(
      token,
      normalized,
      amountRaw,
      nullifier.toString(),
      secret.toString(),
      commitment,
      nullifierHash,
    );
  }

  static async deserialize(noteString: string): Promise<Note> {
    const parts = noteString.split("-");

    if (parts.length !== 5) {
      throw new NoteError(
        `Invalid note format: expected 5 parts, got ${parts.length}`,
      );
    }

    const [prefix, token, uiAmount, nullifierStr, secretStr] = parts;

    if (prefix !== "voidify") {
      throw new NoteError(
        `Invalid prefix: expected 'voidify', got '${prefix}'`,
      );
    }

    const decimals = decimalsForToken(token);
    const amountRaw = parseUnits(uiAmount, decimals);
    const normalized = formatUnits(amountRaw, decimals);

    const nullifier = BigInt(nullifierStr);
    const secret = BigInt(secretStr);

    const { commitment, nullifierHash } = await Note.computeHashes(
      nullifier,
      secret,
      amountRaw,
    );

    return new Note(
      token,
      normalized,
      amountRaw,
      nullifier.toString(),
      secret.toString(),
      commitment,
      nullifierHash,
    );
  }

  serialize(): string {
    return `voidify-${this.token}-${this.amount}-${this.nullifier}-${this.secret}`;
  }

  static async verify(
    ctx: Context,
    noteString: string,
  ): Promise<NoteVerificationResult> {
    let note: Note;
    try {
      note = await Note.deserialize(noteString);
    } catch (error) {
      return {
        status: "invalid",
        reason: error instanceof Error ? error.message : String(error),
      };
    }

    return note.verify(ctx);
  }

  async verify(ctx: Context): Promise<NoteVerificationResult> {
    const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);

    const nullifierBytes = bigIntToBytes(BigInt(this.nullifierHash));
    const nullifierPda = voidifyProgram.nullifier(nullifierBytes);
    const nullifierAccount = await ctx.connection.getAccountInfo(nullifierPda);
    if (nullifierAccount !== null) {
      return {
        status: "used",
        note: this,
        reason:
          "Note already used: this note has been withdrawn. Each deposit note can be used only once.",
      };
    }

    const client = new SubstreamCliClient(ctx);
    await client.init();
    const depositModule = client.module("deposit");
    await depositModule.sync(this.amountRaw);
    const deposits = await depositModule.list(this.amountRaw);
    const commitmentInPool = deposits.some(
      (d) => d.commitment === this.commitment,
    );
    if (!commitmentInPool) {
      return {
        status: "invalid",
        note: this,
        reason:
          "Invalid note: deposit not found in the pool. Verify the note is correct and the deposit transaction has been confirmed.",
      };
    }

    return { status: "available", note: this };
  }

  private static async computeHashes(
    nullifier: bigint,
    secret: bigint,
    amount: bigint,
  ): Promise<{ commitment: string; nullifierHash: string }> {
    const { buildPoseidon } = await import("circomlibjs");
    const poseidon = await buildPoseidon();

    const commitment = poseidon([nullifier, secret, amount]);
    const nullifierHash = poseidon([nullifier]);

    return {
      commitment: poseidon.F.toString(commitment),
      nullifierHash: poseidon.F.toString(nullifierHash),
    };
  }
}
