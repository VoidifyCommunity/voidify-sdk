import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { deposit, listNovaDeposits } from "@/voidify/nova/index.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";
import { withCliProgress } from "@/cli/progress.js";
import { parsePaginationOptions } from "@/cli/parse.js";
import { syncOptions } from "@/cli/sync.js";
import {
  addNovaPassphraseOption,
  resolveNovaPassphrase,
} from "./passphrase.js";
import { assertCliNovaExternalAmount } from "./amount-limits.js";

export function buildNovaDepositCommand(program: Command): Command {
  const depositCommand = addNovaPassphraseOption(
    new Command("deposit")
      .argument("<amount>", "Deposit amount")
      .description("Deposit into the Nova privacy pool")
      .option("--token <symbol>", "Token symbol", "SOL"),
  ).action(
    runAction("Nova deposit failed", async (amount: string, options) => {
      const ctx = await createServiceContext(program.opts<GlobalOptions>());
      await assertCliNovaExternalAmount(ctx, amount, options.token, "deposit");
      const passphrase = await resolveNovaPassphrase(options);
      const result = await deposit(ctx, amount, options.token, passphrase);
      console.log("Note generated:", {
        note: result.note,
        commitment: result.commitment,
      });
      console.log("Transaction successful:", { txSignature: result.signature });
    }),
  );

  depositCommand
    .command("list")
    .description("List Nova deposit events")
    .option(
      "--token <symbol-or-mint>",
      "Filter by token symbol or mint address",
    )
    .option("--offset <number>", "Pagination offset")
    .option("--limit <number>", "Page size")
    .action(
      runAction("List Nova deposits failed", async (options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const rows = await withCliProgress("Sync Nova deposits", (progress) =>
          listNovaDeposits(ctx, {
            ...(options.token !== undefined ? { token: options.token } : {}),
            ...parsePaginationOptions(options),
            ...syncOptions(progress),
          }),
        );
        console.log("Nova deposit events:", { rows });
      }),
    );

  return depositCommand;
}
