import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { directWithdraw } from "@/voidify/classic/index.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";

export function buildClassicDirectWithdrawCommand(program: Command): Command {
  return new Command("direct-withdraw")
    .argument("<note>", "Classic note")
    .description("Withdraw a classic note directly without a relayer")
    .requiredOption("--recipient <pubkey>", "Recipient address")
    .action(
      runAction(
        "Classic direct withdraw failed",
        async (note: string, options) => {
          const ctx = await createServiceContext(program.opts<GlobalOptions>());
          const result = await directWithdraw(ctx, note, options.recipient);
          console.log("Direct withdraw successful:", { txSignature: result });
        },
      ),
    );
}
