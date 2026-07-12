import { Command } from "commander";
import { buildNovaDepositCommand } from "./deposit.js";
import { buildNovaDirectWithdrawCommand } from "./direct-withdraw.js";
import { buildNovaNoteCommand } from "./note.js";
import { buildNovaPoolCommand } from "./pool.js";
import { buildNovaWithdrawCommand } from "./withdraw.js";

export function registerNovaCommands(program: Command): void {
  const cmd = new Command("nova")
    .enablePositionalOptions()
    .description("Nova privacy pool commands");

  cmd.addCommand(buildNovaDepositCommand(program));
  cmd.addCommand(buildNovaDirectWithdrawCommand(program));
  cmd.addCommand(buildNovaWithdrawCommand(program));
  cmd.addCommand(buildNovaPoolCommand(program));
  cmd.addCommand(buildNovaNoteCommand(program));

  program.addCommand(cmd);
}
