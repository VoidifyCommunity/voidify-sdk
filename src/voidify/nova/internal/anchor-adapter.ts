import type { TransactionInstruction } from "@solana/web3.js";
import type { VoidifyProgram } from "../../program.js";

type NovaMethodName =
  | "closeWithdrawNovaSol"
  | "closeWithdrawNovaSpl"
  | "closeDirectWithdrawNovaSol"
  | "closeDirectWithdrawNovaSpl"
  | "deductRelayerForWithdrawNovaSol"
  | "deductRelayerForWithdrawNovaSpl"
  | "depositNovaSol"
  | "depositNovaSpl"
  | "executeDirectWithdrawNovaSol"
  | "executeDirectWithdrawNovaSpl"
  | "executeWithdrawNovaSol"
  | "executeWithdrawNovaSpl"
  | "prepareWithdrawNovaSol"
  | "prepareWithdrawNovaSpl"
  | "prepareDirectWithdrawNovaSol"
  | "prepareDirectWithdrawNovaSpl";

interface NovaInstructionBuilder {
  accountsPartial(accounts: Record<string, unknown>): {
    instruction(): Promise<TransactionInstruction>;
  };
}

type NovaAnchorMethods = Record<
  NovaMethodName,
  (...args: unknown[]) => NovaInstructionBuilder
>;

/**
 * Compatibility boundary for Nova methods whose runtime IDL is normalized by
 * VoidifyProgram. Keep the dynamic Anchor access here so Nova workflows remain
 * statically typed and independent from generated-IDL quirks.
 */
export async function buildNovaAnchorInstruction(
  voidify: VoidifyProgram,
  method: NovaMethodName,
  args: readonly unknown[],
  accounts: Record<string, unknown>,
): Promise<TransactionInstruction> {
  const methods = voidify.program.methods as unknown as NovaAnchorMethods;
  return methods[method](...args)
    .accountsPartial(accounts)
    .instruction();
}
