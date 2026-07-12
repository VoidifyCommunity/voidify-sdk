import { TransactionInstruction } from "@solana/web3.js";
import { Context } from "@/context.js";
import type { NovaTransactionData } from "./types.js";

export async function zeroTransactNovaIx(
  _ctx: Context,
  _tx: NovaTransactionData,
): Promise<TransactionInstruction[]> {
  throw new Error("zeroTransactNova is not supported by the current program IDL");
}
