import { getAssociatedTokenAddress } from "@solana/spl-token";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { Context } from "@/context.js";
import { VoidifyProgram } from "../../program.js";
import {
  novaComputeBudgetIx,
  novaDepositArgs,
  novaWithdrawArgs,
} from "../common.js";
import { NATIVE_SOL_MINT_ADDRESS } from "../note.js";
import type { NovaTransactionData } from "../types.js";
import { buildNovaAnchorInstruction } from "./anchor-adapter.js";

export async function buildDepositNovaInstructions(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const mint = new PublicKey(tx.mintAddress);
  const isSol = mint.toBase58() === NATIVE_SOL_MINT_ADDRESS;
  const ix = isSol
    ? await buildNovaAnchorInstruction(
        voidify,
        "depositNovaSol",
        novaDepositArgs(tx),
        {
          novaPool: voidify.novaPool(mint),
          nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
          novaEventCounter: voidify.novaEventCounter(),
          poolTreasury: voidify.novaPoolTreasury(),
          signer: ctx.publicKey,
        },
      )
    : await buildNovaAnchorInstruction(
        voidify,
        "depositNovaSpl",
        novaDepositArgs(tx),
        {
          tokenMint: mint,
          novaPool: voidify.novaPool(mint),
          nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
          novaEventCounter: voidify.novaEventCounter(),
          poolTreasury: voidify.novaPoolTreasury(mint),
          depositorTokenAccount: await getAssociatedTokenAddress(
            mint,
            ctx.publicKey,
          ),
          signer: ctx.publicKey,
        },
      );
  return [novaComputeBudgetIx(), ix];
}

export async function buildWithdrawNovaInstructionGroups(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
  relayer: string,
  switchboardQuote: PublicKey,
): Promise<TransactionInstruction[][]> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const recipientPubkey = new PublicKey(recipient);
  const relayerPubkey = new PublicKey(relayer);
  const txWithAccounts: NovaTransactionData = {
    ...tx,
    recipient: recipientPubkey.toBase58(),
    relayer: relayerPubkey.toBase58(),
  };
  const mint = new PublicKey(tx.mintAddress);
  const isSol = mint.toBase58() === NATIVE_SOL_MINT_ADDRESS;
  const [treasuryConfig, stakeConfig] = await Promise.all([
    voidify.program.account.treasuryConfig.fetch(voidify.treasuryConfig()),
    voidify.program.account.stakeConfig.fetch(voidify.stakeConfig()),
  ]);
  const stakeTokenMint = stakeConfig.stakeTokenMint;
  const treasuryAddress = treasuryConfig.treasuryAddress;
  const treasuryTokenAccount = await getAssociatedTokenAddress(
    stakeTokenMint,
    treasuryAddress,
    true,
  );
  const pendingWithdraw = voidify.novaPendingWithdraw(tx.proof.inputNullifier);

  let prepareIx: TransactionInstruction;
  let deductIx: TransactionInstruction;
  let executeIx: TransactionInstruction;

  if (isSol) {
    prepareIx = await buildNovaAnchorInstruction(
      voidify,
      "prepareWithdrawNovaSol",
      novaWithdrawArgs(txWithAccounts),
      {
        novaPool: voidify.novaPool(mint),
        nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
        pendingWithdraw,
        relayer: relayerPubkey,
        relayerConfig: voidify.relayerConfig(relayerPubkey),
        treasuryConfig: voidify.treasuryConfig(),
        signer: ctx.publicKey,
      },
    );
    deductIx = await buildNovaAnchorInstruction(
      voidify,
      "deductRelayerForWithdrawNovaSol",
      [],
      {
        pendingWithdraw,
        tokenMint: mint,
        relayer: relayerPubkey,
        relayerStake: voidify.relayerStake(relayerPubkey),
        relayerEventCounter: voidify.relayerEventCounter(),
        stakeConfig: voidify.stakeConfig(),
        stakeTokenMint,
        treasuryConfig: voidify.treasuryConfig(),
        oracleConfig: voidify.oracleConfig(mint),
        relayerStakeVault: voidify.relayerStakeVault(relayerPubkey),
        stakingRewardVault: treasuryConfig.stakingRewardVault,
        treasuryAddress,
        treasuryTokenAccount,
        switchboardQuote,
      },
    );
    executeIx = await buildNovaAnchorInstruction(
      voidify,
      "executeWithdrawNovaSol",
      [],
      {
        pendingWithdraw,
        novaPool: voidify.novaPool(mint),
        nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
        novaEventCounter: voidify.novaEventCounter(),
        poolTreasury: voidify.novaPoolTreasury(),
        recipient: recipientPubkey,
        relayer: relayerPubkey,
        relayerEventCounter: voidify.relayerEventCounter(),
        rentPayer: ctx.publicKey,
        signer: ctx.publicKey,
      },
    );
  } else {
    const recipientTokenAccount = await getAssociatedTokenAddress(
      mint,
      recipientPubkey,
    );
    const relayerTokenAccount = await getAssociatedTokenAddress(
      mint,
      relayerPubkey,
    );

    prepareIx = await buildNovaAnchorInstruction(
      voidify,
      "prepareWithdrawNovaSpl",
      novaWithdrawArgs(txWithAccounts),
      {
        tokenMint: mint,
        novaPool: voidify.novaPool(mint),
        nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
        pendingWithdraw,
        relayer: relayerPubkey,
        relayerConfig: voidify.relayerConfig(relayerPubkey),
        treasuryConfig: voidify.treasuryConfig(),
        signer: ctx.publicKey,
      },
    );
    deductIx = await buildNovaAnchorInstruction(
      voidify,
      "deductRelayerForWithdrawNovaSpl",
      [],
      {
        pendingWithdraw,
        tokenMint: mint,
        relayer: relayerPubkey,
        relayerStake: voidify.relayerStake(relayerPubkey),
        relayerEventCounter: voidify.relayerEventCounter(),
        stakeConfig: voidify.stakeConfig(),
        stakeTokenMint,
        treasuryConfig: voidify.treasuryConfig(),
        oracleConfig: voidify.oracleConfig(mint),
        relayerStakeVault: voidify.relayerStakeVault(relayerPubkey),
        stakingRewardVault: treasuryConfig.stakingRewardVault,
        treasuryAddress,
        treasuryTokenAccount,
        switchboardQuote,
      },
    );
    executeIx = await buildNovaAnchorInstruction(
      voidify,
      "executeWithdrawNovaSpl",
      [],
      {
        pendingWithdraw,
        tokenMint: mint,
        novaPool: voidify.novaPool(mint),
        nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
        novaEventCounter: voidify.novaEventCounter(),
        poolTreasury: voidify.novaPoolTreasury(mint),
        recipient: recipientPubkey,
        recipientTokenAccount,
        relayer: relayerPubkey,
        relayerTokenAccount,
        relayerEventCounter: voidify.relayerEventCounter(),
        rentPayer: ctx.publicKey,
        signer: ctx.publicKey,
      },
    );
  }

  return [
    [novaComputeBudgetIx(), prepareIx],
    [novaComputeBudgetIx(), deductIx, executeIx],
  ];
}

export async function buildDirectWithdrawNovaInstructionGroups(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
): Promise<TransactionInstruction[][]> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const recipientPubkey = new PublicKey(recipient);
  const txWithAccounts: NovaTransactionData = {
    ...tx,
    recipient: recipientPubkey.toBase58(),
    relayer: ctx.publicKey.toBase58(),
  };
  const mint = new PublicKey(tx.mintAddress);
  const isSol = mint.toBase58() === NATIVE_SOL_MINT_ADDRESS;
  const treasuryConfig = await voidify.program.account.treasuryConfig.fetch(
    voidify.treasuryConfig(),
  );

  const pendingDirectWithdraw = voidify.novaPendingDirectWithdraw(
    tx.proof.inputNullifier,
  );
  const prepareAccounts = {
    novaPool: voidify.novaPool(mint),
    nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
    pendingDirectWithdraw,
    treasuryConfig: voidify.treasuryConfig(),
    recipient: recipientPubkey,
    sender: ctx.publicKey,
  };

  const prepareIx = isSol
    ? await buildNovaAnchorInstruction(
        voidify,
        "prepareDirectWithdrawNovaSol",
        novaWithdrawArgs(txWithAccounts),
        prepareAccounts,
      )
    : await buildNovaAnchorInstruction(
        voidify,
        "prepareDirectWithdrawNovaSpl",
        novaWithdrawArgs(txWithAccounts),
        {
          ...prepareAccounts,
          tokenMint: mint,
        },
      );

  const executeAccounts = {
    pendingDirectWithdraw,
    novaPool: voidify.novaPool(mint),
    nullifier: voidify.novaNullifier(tx.proof.inputNullifier),
    novaEventCounter: voidify.novaEventCounter(),
    treasuryConfig: voidify.treasuryConfig(),
    recipient: recipientPubkey,
    sender: ctx.publicKey,
    executor: ctx.publicKey,
  };
  const executeIx = isSol
    ? await buildNovaAnchorInstruction(
        voidify,
        "executeDirectWithdrawNovaSol",
        [],
        {
          ...executeAccounts,
          poolTreasury: voidify.novaPoolTreasury(),
          treasurySolDestination: treasuryConfig.treasuryAddress,
        },
      )
    : await buildNovaAnchorInstruction(
        voidify,
        "executeDirectWithdrawNovaSpl",
        [],
        {
          ...executeAccounts,
          tokenMint: mint,
          poolTreasury: voidify.novaPoolTreasury(mint),
          recipientTokenAccount: await getAssociatedTokenAddress(
            mint,
            recipientPubkey,
            true,
          ),
          treasuryAddress: treasuryConfig.treasuryAddress,
          treasuryTokenAccount: await getAssociatedTokenAddress(
            mint,
            treasuryConfig.treasuryAddress,
            true,
          ),
        },
      );

  return [
    [novaComputeBudgetIx(), prepareIx],
    [novaComputeBudgetIx(), executeIx],
  ];
}

export async function buildDirectWithdrawNovaInstructions(
  ctx: Context,
  tx: NovaTransactionData,
  recipient: string,
): Promise<TransactionInstruction[]> {
  const groups = await buildDirectWithdrawNovaInstructionGroups(
    ctx,
    tx,
    recipient,
  );
  return groups.flatMap((group, index) =>
    index === 0 ? group : group.slice(1),
  );
}

export async function buildCloseNovaWithdrawInstructions(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const mint = new PublicKey(tx.mintAddress);
  const isSol = mint.toBase58() === NATIVE_SOL_MINT_ADDRESS;
  const inputNullifier = tx.proof.inputNullifier;
  const ix = await buildNovaAnchorInstruction(
    voidify,
    isSol ? "closeWithdrawNovaSol" : "closeWithdrawNovaSpl",
    [],
    {
      pendingWithdraw: voidify.novaPendingWithdraw(inputNullifier),
      nullifier: voidify.novaNullifier(inputNullifier),
      rentPayer: ctx.publicKey,
      signer: ctx.publicKey,
    },
  );
  return [ix];
}

export async function buildCloseDirectNovaWithdrawInstructions(
  ctx: Context,
  tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const mint = new PublicKey(tx.mintAddress);
  const inputNullifier = tx.proof.inputNullifier;
  const ix = await buildNovaAnchorInstruction(
    voidify,
    mint.toBase58() === NATIVE_SOL_MINT_ADDRESS
      ? "closeDirectWithdrawNovaSol"
      : "closeDirectWithdrawNovaSpl",
    [],
    {
      pendingDirectWithdraw:
        voidify.novaPendingDirectWithdraw(inputNullifier),
      nullifier: voidify.novaNullifier(inputNullifier),
      sender: ctx.publicKey,
    },
  );
  return [ix];
}
