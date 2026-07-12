import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { listWithdrawals, withdraw } from "@/voidify/classic/index.js";
import {
  createServiceContext,
  SOL_DECIMALS,
  type GlobalOptions,
} from "@/cli/helpers.js";
import { createCliProgressBar, withCliProgress } from "@/cli/progress.js";
import { parseAmount, parsePaginationOptions } from "@/cli/parse.js";
import { syncOptions } from "@/cli/sync.js";

export function buildClassicWithdrawCommand(program: Command): Command {
  const withdrawCommand = new Command("withdraw")
    .argument("<note>", "Classic note")
    .description("Withdraw a classic note through a relayer")
    .option("--recipient <pubkey>", "Recipient address")
    .option("--relayer <name>", "Relayer name")
    .option(
      "--send-rpc",
      "Send this client's RPC URL to the relayer for this withdraw request",
    )
    .action(
      runAction("Classic withdraw failed", async (note: string, options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const depositProgress = createCliProgressBar("Sync deposits");
        const relayerProgress = createCliProgressBar("Sync relayers");
        const result = await (async () => {
          try {
            return await withdraw(
              ctx,
              note,
              options.recipient,
              options.relayer,
              {
                depositSync: syncOptions(depositProgress),
                relayerSync: syncOptions(relayerProgress),
              },
              options.sendRpc ?? false,
            );
          } finally {
            depositProgress.finish();
            relayerProgress.finish();
          }
        })();
        console.log("Withdraw successful:", { txSignature: result });
      }),
    );

  withdrawCommand
    .command("list <amount>")
    .description("List classic withdrawal events")
    .option("--offset <number>", "Pagination offset")
    .option("--limit <number>", "Page size")
    .action(
      runAction(
        "List classic withdrawals failed",
        async (amount: string, options) => {
          const ctx = await createServiceContext(program.opts<GlobalOptions>());
          const rows = await withCliProgress(
            "Sync classic withdrawals",
            (progress) =>
              listWithdrawals(ctx, parseAmount(amount, SOL_DECIMALS), {
                ...parsePaginationOptions(options),
                sync: syncOptions(progress),
              }),
          );
          console.log("Classic withdrawal events:", { rows });
        },
      ),
    );

  return withdrawCommand;
}
