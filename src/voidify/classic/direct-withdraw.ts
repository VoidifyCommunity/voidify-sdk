import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { Context } from "@/context.js";
import { toBN } from "@/utils/amount.js";
import { bigIntToBytes } from "@/utils/bytes.js";
import { proofToBytes } from "@/utils/proof.js";
import { signAndSend } from "@/utils/tx.js";
import { SubstreamCliClient } from "@/substream/client.js";
import { VoidifyProgram } from "../program.js";
import { Note } from "./note.js";
import { generateClassicProof } from "./prover.js";

const DIRECT_WITHDRAW_COMPUTE_UNIT_LIMIT = 600_000;

function directWithdrawComputeBudgetIx(): TransactionInstruction {
  return ComputeBudgetProgram.setComputeUnitLimit({
    units: DIRECT_WITHDRAW_COMPUTE_UNIT_LIMIT,
  });
}

export async function directWithdrawIx(
  ctx: Context,
  proof: Uint8Array,
  root: Uint8Array,
  nullifierHash: Uint8Array,
  recipient: string,
  fee: bigint,
  treasury: bigint,
  denomination: bigint,
): Promise<TransactionInstruction[]> {
  const recipientPubkey = new PublicKey(recipient);

  const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);

  const treasuryConfig =
    await voidifyProgram.program.account.treasuryConfig.fetch(
      voidifyProgram.treasuryConfig(),
    );

  const ix = await voidifyProgram.program.methods
    .directWithdraw(
      Array.from(proof),
      Array.from(root),
      Array.from(nullifierHash),
      toBN(fee),
      toBN(treasury),
    )
    .accountsPartial({
      sender: ctx.publicKey,
      recipient: recipientPubkey,
      pool: voidifyProgram.pool(denomination),
      treasurySolDestination: treasuryConfig.treasuryAddress as PublicKey,
    })
    .instruction();

  return [directWithdrawComputeBudgetIx(), ix];
}

export async function directWithdraw(
  ctx: Context,
  note_str: string,
  recipient: string,
): Promise<string> {
  const note = await Note.deserialize(note_str);
  const recipientPubkey = new PublicKey(recipient);

  const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);

  const nullifierBytes = bigIntToBytes(BigInt(note.nullifierHash));
  const nullifierPda = voidifyProgram.nullifier(nullifierBytes);
  const nullifierAccount = await ctx.connection.getAccountInfo(nullifierPda);
  if (nullifierAccount !== null) {
    throw new Error(
      "Note already used: this note has been withdrawn. Each deposit note can be used only once.",
    );
  }

  const client = new SubstreamCliClient(ctx);
  await client.init();
  const depositModule = client.module("deposit");
  await depositModule.sync(note.amountRaw);
  const deposits = await depositModule.list(note.amountRaw);
  const commitments = [...deposits]
    .sort((a, b) => a.index - b.index)
    .map((d) => d.commitment);
  if (commitments.length === 0) {
    throw new Error("Failed to get commitments.");
  }
  if (!commitments.includes(note.commitment)) {
    throw new Error(
      "Invalid note: deposit not found in the pool. Verify the note is correct and the deposit transaction has been confirmed.",
    );
  }

  const treasuryConfig =
    await voidifyProgram.program.account.treasuryConfig.fetch(
      voidifyProgram.treasuryConfig(),
    );
  const fee = 0n;
  const treasury =
    (note.amountRaw * BigInt(treasuryConfig.directWithdrawBps)) / 10000n;

  const { root, proof } = await generateClassicProof(
    note.nullifier,
    note.secret,
    note.amountRaw.toString(),
    note.commitment,
    note.nullifierHash,
    recipientPubkey,
    ctx.publicKey,
    fee,
    treasury,
    commitments,
    ctx.wasmPath,
    ctx.zkeyPath,
  );

  const proofBytes = new Uint8Array(await proofToBytes(proof));
  const rootBytes = bigIntToBytes(BigInt(root));
  const nullifierHashBytes = bigIntToBytes(BigInt(note.nullifierHash));

  const ixs = await directWithdrawIx(
    ctx,
    proofBytes,
    rootBytes,
    nullifierHashBytes,
    recipient,
    fee,
    treasury,
    note.amountRaw,
  );

  return signAndSend(ctx, ixs);
}
