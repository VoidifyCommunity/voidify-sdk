import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import { Note } from "@/voidify/classic/note.js";
import { formatUnits } from "@/utils/amount.js";
import {
  createServiceContext,
  SOL_DECIMALS,
  type GlobalOptions,
} from "@/cli/helpers.js";

export function buildClassicNoteCommand(program: Command): Command {
  const noteCommand = new Command("note")
    .enablePositionalOptions()
    .description("Classic note commands");

  noteCommand
    .command("gen <amount>")
    .description("Generate a note; amount uses UI units such as 1 for 1 SOL")
    .action(
      runAction("Generate note failed", async (amount: string) => {
        const note = await Note.generate(amount);
        console.log("Note generated:", {
          note: note.serialize(),
          commitment: note.commitment,
        });
      }),
    );

  noteCommand
    .command("verify <note>")
    .description("Verify a note status")
    .action(
      runAction("Note verify failed", async (note_str) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const result = await Note.verify(ctx, note_str);

        if (result.status !== "available") {
          console.log("Note status:", {
            status: result.status,
            reason: result.reason,
          });
          process.exitCode = 1;
          return;
        }

        const note = result.note!;
        console.log("Note status:", { status: result.status });
        console.log("Note details:", {
          amount: note.amount,
          amountInSol: formatUnits(note.amountRaw, SOL_DECIMALS),
          commitment: note.commitment,
          nullifierHash: note.nullifierHash,
        });
      }),
    );

  return noteCommand;
}
