import type { Context } from "@/context.js";
import { VoidifyProgram } from "../../program.js";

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
