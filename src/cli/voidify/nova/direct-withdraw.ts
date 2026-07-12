import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";
import { withCliProgress } from "@/cli/progress.js";
import { syncOptions } from "@/cli/sync.js";
import { directWithdraw } from "@/voidify/nova/index.js";
import {
  addNovaPassphraseOption,
  resolveNovaPassphrase,
} from "./passphrase.js";
import { assertCliNovaExternalAmount } from "./amount-limits.js";

export function buildNovaDirectWithdrawCommand(program: Command): Command {
  return addNovaPassphraseOption(
    new Command("direct-withdraw")
      .argument("<amount>", "Withdraw amount")
      .description("Withdraw from the latest Nova note without a relayer")
      .requiredOption("--recipient <pubkey>", "Recipient wallet owner address")
      .option("--token <symbol>", "Token symbol", "SOL"),
  ).action(
    runAction(
      "Nova direct withdraw failed",
      async (amount: string, options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        await assertCliNovaExternalAmount(
          ctx,
          amount,
          options.token,
          "direct withdraw",
        );
        const passphrase = await resolveNovaPassphrase(options);
        const signature = await withCliProgress(
          "Sync Nova commitments",
          (progress) =>
            directWithdraw(
              ctx,
              amount,
              options.recipient,
              syncOptions(progress),
              options.token,
              passphrase,
            ),
        );
        console.log("Nova direct withdraw successful:", {
          txSignature: signature,
        });
      },
    ),
  );
}
