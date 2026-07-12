import {
  type Commitment,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { Context } from "@/context.js";
import type { TxMode, TxResult } from "@/types/index.js";
import { assertTransactionFits } from "@/utils/tx-size.js";

export interface SendTxOptions {
  confirmationCommitment?: Commitment;
}

export interface TxExecutionOptions<
  M extends TxMode = "send",
> extends SendTxOptions {
  mode?: M;
}

export async function buildTx(
  ctx: Context,
  txOrIxs: TransactionInstruction[] | VersionedTransaction,
): Promise<{
  tx: VersionedTransaction;
  blockhash: string;
  lastValidBlockHeight: number;
}> {
  if (Array.isArray(txOrIxs)) {
    if (!ctx.wallet) {
      throw new Error("wallet is required to build a transaction from ixs");
    }
    const latest = await ctx.connection.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: ctx.wallet.publicKey,
        recentBlockhash: latest.blockhash,
        instructions: txOrIxs,
      }).compileToV0Message(),
    );
    assertTransactionFits(tx);
    return {
      tx,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    };
  }

  const tx = txOrIxs;
  assertTransactionFits(tx);
  return {
    tx,
    blockhash: tx.message.recentBlockhash,
    lastValidBlockHeight:
      (await ctx.connection.getBlockHeight("confirmed")) + 150,
  };
}

export async function signAndSend(
  ctx: Context,
  txOrIxs: TransactionInstruction[] | VersionedTransaction,
  options: SendTxOptions = {},
): Promise<string> {
  if (!ctx.wallet) {
    throw new Error("wallet is required to sign transactions");
  }

  const { tx, blockhash, lastValidBlockHeight } = await buildTx(ctx, txOrIxs);

  const signedTx = await ctx.wallet.signTransaction(tx);

  const signature = bs58.encode(signedTx.signatures[0]);

  try {
    await ctx.connection.sendTransaction(signedTx, {
      preflightCommitment: "processed",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    if (!msg.toLowerCase().includes("already been processed")) {
      throw err;
    }
  }

  await ctx.connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    options.confirmationCommitment ?? "confirmed",
  );
  return signature;
}

export async function signAllAndSendSequentially(
  ctx: Context,
  txGroups: TransactionInstruction[][],
  options: SendTxOptions[] = [],
): Promise<string[]> {
  if (!ctx.wallet) {
    throw new Error("wallet is required to sign transactions");
  }

  const signAllTransactions = ctx.wallet.signAllTransactions?.bind(ctx.wallet);
  if (!signAllTransactions) {
    const signatures: string[] = [];
    for (const [index, txGroup] of txGroups.entries()) {
      signatures.push(await signAndSend(ctx, txGroup, options[index]));
    }
    return signatures;
  }

  const built = await Promise.all(txGroups.map((txGroup) => buildTx(ctx, txGroup)));
  const signed = await signAllTransactions(built.map(({ tx }) => tx));
  if (signed.length !== built.length) {
    throw new Error(
      `wallet signed ${signed.length} transactions, expected ${built.length}`,
    );
  }

  const signatures: string[] = [];
  for (const [index, signedTx] of signed.entries()) {
    const signature = bs58.encode(signedTx.signatures[0]);
    try {
      await ctx.connection.sendTransaction(signedTx, {
        preflightCommitment: "processed",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes("already been processed")) {
        throw err;
      }
    }

    const { blockhash, lastValidBlockHeight } = built[index];
    await ctx.connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      options[index]?.confirmationCommitment ?? "confirmed",
    );
    signatures.push(signature);
  }
  return signatures;
}

export async function executeTransaction<M extends TxMode = "send">(
  ctx: Context,
  ixs: TransactionInstruction[],
  options: TxExecutionOptions<M> = {},
): Promise<TxResult<M>> {
  if (options.mode === "build") {
    return (await buildTx(ctx, ixs)).tx as TxResult<M>;
  }
  return (await signAndSend(ctx, ixs, options)) as TxResult<M>;
}

export function makeCommand<TArgs extends unknown[]>(
  ixFn: (ctx: Context, ...args: TArgs) => Promise<TransactionInstruction[]>,
): <M extends TxMode = "send">(
  ctx: Context,
  ...args: [...TArgs, txOptions?: TxExecutionOptions<M>]
) => Promise<TxResult<M>> {
  return async (ctx, ...rest) => {
    const last = rest.at(-1);
    const hasTxOptions = isTxExecutionOptions(last);
    const args = (hasTxOptions ? rest.slice(0, -1) : rest) as TArgs;
    const options = hasTxOptions ? last : {};
    const ixs = await ixFn(ctx, ...args);
    return executeTransaction(ctx, ixs, options) as never;
  };
}

function isTxExecutionOptions(
  value: unknown,
): value is TxExecutionOptions<TxMode> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    ("mode" in value || "confirmationCommitment" in value)
  );
}
