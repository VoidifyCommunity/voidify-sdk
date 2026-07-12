import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { listNovaWithdrawals, withdraw } from "@/voidify/nova/index.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";
import { createCliProgressBar, withCliProgress } from "@/cli/progress.js";
import { parsePaginationOptions } from "@/cli/parse.js";
import { syncOptions } from "@/cli/sync.js";
import {
  addNovaPassphraseOption,
  resolveNovaPassphrase,
} from "./passphrase.js";
import { assertCliNovaExternalAmount } from "./amount-limits.js";

export function buildNovaWithdrawCommand(program: Command): Command {
  const withdrawCommand = addNovaPassphraseOption(
    new Command("withdraw")
      .argument("<amount>", "Withdraw amount")
      .description("Withdraw from the latest Nova note through a relayer")
      .requiredOption("--recipient <pubkey>", "Recipient wallet owner address")
      .option("--token <symbol>", "Token symbol", "SOL")
      .option("--relayer <name>", "Relayer name")
      .option(
        "--send-rpc",
        "Send this client's RPC URL to the relayer for this withdraw request",
      ),
  ).action(
    runAction("Nova withdraw failed", async (amount: string, options) => {
      const ctx = await createServiceContext(program.opts<GlobalOptions>());
      await assertCliNovaExternalAmount(ctx, amount, options.token, "withdraw");
      const passphrase = await resolveNovaPassphrase(options);
      const novaProgress = createCliProgressBar("Sync Nova commitments");
      const relayerProgress = createCliProgressBar("Sync relayers");
      const result = await (async () => {
        try {
          return await withdraw(
            ctx,
            amount,
            options.recipient,
            options.relayer,
            {
              ...syncOptions(novaProgress),
              relayerSync: syncOptions(relayerProgress),
            },
            options.sendRpc ?? false,
            options.token,
            passphrase,
          );
        } finally {
          novaProgress.finish();
          relayerProgress.finish();
        }
      })();
      if (result.signatures.length > 1) {
        console.log("Transactions sent:", {
          prepareSignature: result.signatures[0],
          finalizeSignature: result.signature,
        });
      } else {
        console.log("Transaction sent:", { txSignature: result.signature });
      }
    }),
  );

  withdrawCommand
    .command("list")
    .description("List Nova withdrawal events")
    .option(
      "--token <symbol-or-mint>",
      "Filter by token symbol or mint address",
    )
    .option("--offset <number>", "Pagination offset")
    .option("--limit <number>", "Page size")
    .action(
      runAction("List Nova withdrawals failed", async (options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const rows = await withCliProgress(
          "Sync Nova withdrawals",
          (progress) =>
            listNovaWithdrawals(ctx, {
              ...(options.token !== undefined ? { token: options.token } : {}),
              ...parsePaginationOptions(options),
              ...syncOptions(progress),
            }),
        );
        console.log("Nova withdrawal events:", { rows });
      }),
    );

  return withdrawCommand;
}
