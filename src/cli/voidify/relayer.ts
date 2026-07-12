import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import {
  contextFromConfig,
  createServiceContext,
  loadCliConfig,
  type GlobalOptions,
} from "@/cli/helpers.js";
import { parseInteger } from "@/cli/parse.js";
import { withCliProgress } from "@/cli/progress.js";
import { indexedOutputOptions } from "@/cli/sync.js";
import { startRelayer } from "@/relayer/server/index.js";
import { listRelayers } from "@/voidify/relayer/list.js";

export function registerRelayerCommands(program: Command): void {
  const relayerCommand = new Command("relayer")
    .enablePositionalOptions()
    .description("Relayer commands");

  relayerCommand
    .command("list [pubkey]")
    .description("List relayer information for a specific relayer")
    .option("-o, --output <file>", "Write output to a file")
    .action(
      runAction("List relayers failed", async (pubkey: string, options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const relayers = await withCliProgress("Sync relayers", (progress) =>
          listRelayers(ctx, pubkey, indexedOutputOptions(options, progress)),
        );
        console.log("Relayer records:");
        console.dir(relayers, { depth: null });
      }),
    );

  relayerCommand
    .command("start")
    .description("Start the relayer HTTP service")
    .option("--port <number>", "Service port")
    .option("--host <host>", "Service listen address")
    .action(
      runAction("Start relayer failed", async (options) => {
        const opts = program.opts<GlobalOptions>();
        const cfg = loadCliConfig(opts);
        if (!cfg.relayerServer) {
          throw new Error(
            "relayerServer is not configured. Set relayerServer to {port, host}, or rerun `voidify config init --type relayer`.",
          );
        }

        const ctx = await contextFromConfig(cfg, opts.keypair);
        await startRelayer(ctx, {
          port: options.port
            ? parseInteger(options.port, "--port", { min: 1, max: 65_535 })
            : cfg.relayerServer.port,
          host: options.host ?? cfg.relayerServer.host,
          tokenFeeds: ctx.tokenFeeds,
        });
      }),
    );

  program.addCommand(relayerCommand);
}
