import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import {
  contextFromConfig,
  createServiceContext,
  expandHome,
  loadCliConfig,
  type GlobalOptions,
} from "@/cli/helpers.js";
import { parseInteger } from "@/cli/parse.js";
import { startSubstream } from "@/substream/server/index.js";
import { listSubstreams } from "@/voidify/substream/list.js";

export function registerSubstreamCommands(program: Command): void {
  const substreamCommand = new Command("substream").description(
    "Substream service commands",
  );

  substreamCommand
    .command("start")
    .description("Start the Substream service")
    .option("--port <number>", "Service port")
    .option("--host <host>", "Service listen address")
    .option("--db <path>", "Database path")
    .action(
      runAction("Substream service failed", async (options) => {
        const opts = program.opts<GlobalOptions>();
        const cfg = loadCliConfig(opts);
        if (!cfg.substreamServer) {
          throw new Error(
            "substreamServer is not configured. Set substreamServer to {port, host, dbPath}, or rerun `voidify config init --type substream`.",
          );
        }
        const dbPath = options.db ?? cfg.substreamServer.dbPath;
        if (!dbPath) {
          throw new Error(
            "substreamServer.dbPath is not configured, and --db was not provided.",
          );
        }
        const ctx = await contextFromConfig(cfg, opts.keypair);
        await startSubstream(ctx, {
          port: options.port
            ? parseInteger(options.port, "--port", { min: 1, max: 65_535 })
            : cfg.substreamServer.port,
          host: options.host ?? cfg.substreamServer.host,
          dbPath: expandHome(dbPath),
        });
      }),
    );

  substreamCommand
    .command("list [owner]")
    .description("List Substream registrations")
    .action(
      runAction("List substreams failed", async (owner?: string) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        console.log(
          "Substream registrations:",
          await listSubstreams(ctx, owner),
        );
      }),
    );

  program.addCommand(substreamCommand);
}
