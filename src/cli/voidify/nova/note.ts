import { Command } from "commander";
import { runAction } from "@/cli/action.js";
import {
  decryptNovaOutput,
  NovaNote,
  resolveNovaTokenConfigFromChain,
} from "@/voidify/nova/note.js";
import { verifyNovaNote } from "@/voidify/nova/commitments.js";
import { base64ToBytes } from "@/utils/bytes.js";
import { formatUnits } from "@/utils/amount.js";
import { createServiceContext, type GlobalOptions } from "@/cli/helpers.js";
import { withCliProgress } from "@/cli/progress.js";
import { syncOptions } from "@/cli/sync.js";
import {
  addNovaPassphraseOption,
  resolveNovaPassphrase,
} from "./passphrase.js";

export function buildNovaNoteCommand(program: Command): Command {
  const noteCommand = new Command("note")
    .enablePositionalOptions()
    .description("Nova note commands");

  noteCommand
    .command("gen <amount>")
    .description(
      "Generate a Nova note; amount uses UI units such as 1 for 1 SOL",
    )
    .option("--token <symbol>", "Token symbol", "SOL")
    .action(
      runAction(
        "Generate Nova note failed",
        async (amount: string, options) => {
          const ctx = await createServiceContext(program.opts<GlobalOptions>());
          const tokenConfig = await resolveNovaTokenConfigFromChain(
            ctx,
            options.token,
          );
          const note = await NovaNote.generate(amount, tokenConfig);
          console.log("Nova note generated:", {
            note: note.serialize(),
            commitment: note.commitment,
          });
        },
      ),
    );

  addNovaPassphraseOption(
    noteCommand
      .command("decrypt <encryptedOutput>")
      .description("Decrypt an explicitly provided Nova encrypted output"),
  ).action(
    runAction(
      "Decrypt Nova output failed",
      async (encryptedOutput: string, options) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const passphrase = await resolveNovaPassphrase(options);
        const note = await decryptNovaOutput(
          ctx,
          base64ToBytes(encryptedOutput),
          passphrase,
        );

        console.log("Nova output decrypted:", {
          note: note.serialize(),
          token: note.token,
          amount: note.amount,
          commitment: note.commitment,
        });
      },
    ),
  );

  noteCommand
    .command("verify <note>")
    .description("Verify a Nova note status")
    .action(
      runAction("Nova note verify failed", async (noteString: string) => {
        const ctx = await createServiceContext(program.opts<GlobalOptions>());
        const status = await withCliProgress(
          "Sync Nova commitments",
          (progress) => verifyNovaNote(ctx, noteString, syncOptions(progress)),
        );

        if (status.status === "invalid") {
          console.log("Nova note status:", {
            status: status.status,
            reason: status.reason,
          });
          process.exitCode = 1;
          return;
        }

        if (status.status === "used") {
          console.log("Nova note status:", {
            status: status.status,
            reason: status.reason,
          });
          process.exitCode = 1;
          return;
        }

        console.log("Nova note status:", { status: "available" });
        console.log("Nova note details:", {
          amount: status.note.amount,
          amountUi: formatUnits(status.note.amountRaw, status.note.decimals),
          token: status.note.token,
          mintAddress: status.note.mintAddress,
          commitment: status.note.commitment,
          commitmentIndex: status.commitmentIndex,
          nullifier: status.nullifier,
        });
      }),
    );

  return noteCommand;
}
