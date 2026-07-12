import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { Context } from "@/context.js";
import { toBN } from "@/utils/amount.js";
import type { WithdrawalRecord } from "@/substream/types.js";
import type { ChainSyncOptions } from "@/substream/chain/index.js";
import { SubstreamCliClient } from "@/substream/client.js";
import { VoidifyProgram } from "../program.js";
import { NATIVE_SOL_MINT_ADDRESS } from "../nova/note.js";

const WITHDRAW_COMPUTE_UNIT_LIMIT = 600_000;

function withdrawComputeBudgetIx(): TransactionInstruction {
  return ComputeBudgetProgram.setComputeUnitLimit({
    units: WITHDRAW_COMPUTE_UNIT_LIMIT,
  });
}

export async function withdrawIx(
  ctx: Context,
  proof: Uint8Array,
  root: Uint8Array,
  nullifierHash: Uint8Array,
  recipient: string,
  relayer: string,
  fee: bigint,
  treasury: bigint,
  switchboardQuote: PublicKey,
  denomination: bigint,
): Promise<TransactionInstruction[]> {
  const recipientPubkey = new PublicKey(recipient);
  const relayerPubkey = new PublicKey(relayer);

  const voidifyProgram = new VoidifyProgram(ctx.connection, ctx.programId);

  const [treasuryConfig, stakeConfig] = await Promise.all([
    voidifyProgram.program.account.treasuryConfig.fetch(
      voidifyProgram.treasuryConfig(),
    ),
    voidifyProgram.program.account.stakeConfig.fetch(
      voidifyProgram.stakeConfig(),
    ),
  ]);
  const stakeTokenMint = stakeConfig.stakeTokenMint as PublicKey;
  const treasuryAddress = treasuryConfig.treasuryAddress as PublicKey;
  const treasuryTokenAccount = await getAssociatedTokenAddress(
    stakeTokenMint,
    treasuryAddress,
    true,
  );

  const ix = await voidifyProgram.program.methods
    .withdraw(
      Array.from(proof),
      Array.from(root),
      Array.from(nullifierHash),
      toBN(fee),
      toBN(treasury),
    )
    .accountsPartial({
      relayer: relayerPubkey,
      recipient: recipientPubkey,
      pool: voidifyProgram.pool(denomination),
      oracleConfig: voidifyProgram.oracleConfig(NATIVE_SOL_MINT_ADDRESS),
      switchboardQuote,
      stakeTokenMint,
      stakingRewardVault: treasuryConfig.stakingRewardVault as PublicKey,
      treasuryAddress,
      treasuryTokenAccount,
    })
    .instruction();

  return [withdrawComputeBudgetIx(), ix];
}

export async function listWithdrawals(
  ctx: Context,
  denomination: bigint,
  options?: {
    offset?: number;
    limit?: number;
    sync?: ChainSyncOptions;
  },
): Promise<WithdrawalRecord[]> {
  const client = new SubstreamCliClient(ctx);
  await client.init();

  const relayerModule = client.module("relayer");
  await relayerModule.sync(options?.sync);
  return relayerModule.withdrawals({
    denomination,
    offset: options?.offset,
    limit: options?.limit,
  });
}
