import type { Context } from "@/context.js";
import {
  fetchNovaExternalAmountLimits,
  parseNovaAmount,
  resolveNovaTokenConfigFromChain,
  type NovaTokenInput,
} from "@/voidify/nova/index.js";
import { formatUnits } from "@/utils/amount.js";

type NovaAmountOperation = "deposit" | "withdraw" | "direct withdraw";

export async function assertCliNovaExternalAmount(
  ctx: Context,
  amount: string,
  token: NovaTokenInput,
  operation: NovaAmountOperation,
): Promise<void> {
  const tokenConfig = await resolveNovaTokenConfigFromChain(ctx, token);
  const amountRaw = parseNovaAmount(amount, tokenConfig);
  const { minExternalAmount, maxExternalAmount } =
    await fetchNovaExternalAmountLimits(ctx, tokenConfig);

  if (amountRaw < minExternalAmount || amountRaw > maxExternalAmount) {
    throw new Error(
      `Nova ${operation} amount must be between ` +
        `${formatUnits(minExternalAmount, tokenConfig.decimals)} and ` +
        `${formatUnits(maxExternalAmount, tokenConfig.decimals)} ${tokenConfig.token}.`,
    );
  }
}
