import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddress,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { Context } from "@/context.js";
import { signAndSend } from "@/utils/tx.js";
import { VoidifyProgram } from "../../program.js";
import { NATIVE_SOL_MINT_ADDRESS } from "../note.js";

export async function ensureNovaRecipientTokenAccount(
  ctx: Context,
  mint: PublicKey,
  owner: PublicKey,
): Promise<void> {
  if (mint.toBase58() === NATIVE_SOL_MINT_ADDRESS) return;

  const tokenAccount = await getAssociatedTokenAddress(mint, owner);
  const account = await ctx.connection.getAccountInfo(
    tokenAccount,
    "confirmed",
  );
  if (account) return;

  await signAndSend(ctx, [
    createAssociatedTokenAccountIdempotentInstruction(
      ctx.publicKey,
      tokenAccount,
      owner,
      mint,
    ),
  ]);
}

export async function fetchNovaTreasuryBps(ctx: Context): Promise<number> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const treasuryConfig = await voidify.program.account.treasuryConfig.fetch(
    voidify.treasuryConfig(),
  );
  return treasuryConfig.treasuryBps;
}

export async function fetchNovaDirectWithdrawBps(
  ctx: Context,
): Promise<number> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const treasuryConfig = await voidify.program.account.treasuryConfig.fetch(
    voidify.treasuryConfig(),
  );
  return treasuryConfig.directWithdrawBps;
}
