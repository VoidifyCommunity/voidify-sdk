#!/usr/bin/env node

import { Command } from "commander";
import { registerClassicCommands } from "@/cli/voidify/classic/index.js";
import { registerNovaCommands } from "@/cli/voidify/nova/index.js";
import { registerRelayerCommands } from "@/cli/voidify/relayer.js";
import { registerSubstreamCommands } from "@/cli/voidify/substream.js";
import { registerConfigCommand } from "@/cli/config/command.js";

const program = new Command();

program
  .enablePositionalOptions()
  .option("-k, --keypair <path>", "Specify the keypair file path")
  .option("--url <url>", "Specify the RPC URL")
  .option("-c, --config <path>", "Specify the client config file path")
  .description(
    "Command-line tool for interacting with the Anchor voidify program",
  );

registerClassicCommands(program);
registerNovaCommands(program);
registerConfigCommand(program);
registerRelayerCommands(program);
registerSubstreamCommands(program);

process.on("unhandledRejection", (reason) => {
  console.error(
    "Unhandled rejection:",
    reason instanceof Error ? reason.message : reason,
  );
  process.exitCode = 1;
});
process.on("uncaughtException", (err) => {
  console.error(
    "Uncaught exception:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});

await program.parseAsync();
