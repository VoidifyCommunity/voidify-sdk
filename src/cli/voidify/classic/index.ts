import { Command } from "commander";
import { buildClassicDirectWithdrawCommand } from "./direct-withdraw.js";
import { buildClassicDepositCommand } from "./deposit.js";
import { buildClassicNoteCommand } from "./note.js";
import { buildClassicWithdrawCommand } from "./withdraw.js";

export function registerClassicCommands(program: Command): void {
  const cmd = new Command("classic")
    .enablePositionalOptions()
    .description("Classic fixed-denomination pool commands");

  cmd.addCommand(buildClassicDepositCommand(program));
  cmd.addCommand(buildClassicWithdrawCommand(program));
  cmd.addCommand(buildClassicDirectWithdrawCommand(program));
  cmd.addCommand(buildClassicNoteCommand(program));
  program.addCommand(cmd);
}
