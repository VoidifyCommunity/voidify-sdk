import { Context } from "@/context.js";
import { VoidifyProgram } from "../program.js";
import {
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
} from "./note.js";

export interface NovaExternalAmountLimits {
  minExternalAmount: bigint;
  maxExternalAmount: bigint;
}

/** Reads the configured inclusive external-amount limits from a Nova pool. */
export async function fetchNovaExternalAmountLimits(
  ctx: Context,
  token: NovaTokenInput = "SOL",
): Promise<NovaExternalAmountLimits> {
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const voidify = new VoidifyProgram(ctx.connection, ctx.programId);
  const novaPool = await voidify.program.account.novaPool.fetch(
    voidify.novaPool(tokenConfig.mintAddress),
  );

  return {
    minExternalAmount: BigInt(novaPool.minExternalAmount.toString()),
    maxExternalAmount: BigInt(novaPool.maxExternalAmount.toString()),
  };
}
